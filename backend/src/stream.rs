use crate::error::{Error, Result};
use base64::Engine;
use flate2::read::DeflateDecoder;
use serde_json::{Map, Value};
use std::io::Read;

pub const ESCAPE_CODE: u8 = 0xff;
pub const QUANT_STEPS: u16 = 65534;
pub const SIGNED_STEPS: i16 = 32767;
pub const MAX_COMPRESSED_BYTES: usize = 262_144;
pub const MAX_DECOMPRESSED_BYTES: usize = 1_048_576;

pub fn decode_base64url(text: &str) -> Result<Vec<u8>> {
    if text.is_empty() || text.len() % 4 == 1 {
        return Err(Error::BadRequest(
            "invalid base64url component payload".into(),
        ));
    }
    let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(text)
        .map_err(|_| Error::BadRequest("malformed base64url component payload".into()))?;
    if bytes.is_empty() || bytes.len() > MAX_COMPRESSED_BYTES {
        return Err(Error::PayloadTooLarge(
            "compressed component exceeds 256 KiB limit".into(),
        ));
    }
    Ok(bytes)
}

pub fn encode_base64url(bytes: &[u8]) -> String {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
}

pub fn inflate_raw_deflate(compressed: &[u8]) -> Result<Vec<u8>> {
    if compressed.is_empty() || compressed.len() > MAX_COMPRESSED_BYTES {
        return Err(Error::PayloadTooLarge(
            "compressed component size out of bounds".into(),
        ));
    }
    let decoder = DeflateDecoder::new(compressed);
    let mut limited = decoder.take((MAX_DECOMPRESSED_BYTES + 1) as u64);
    let mut out = Vec::new();
    limited
        .read_to_end(&mut out)
        .map_err(|_| Error::BadRequest("corrupt DEFLATE stream in component".into()))?;
    if out.is_empty() || out.len() > MAX_DECOMPRESSED_BYTES {
        return Err(Error::PayloadTooLarge(
            "decompressed component exceeds 1 MiB limit".into(),
        ));
    }
    Ok(out)
}

pub struct ByteReader<'a> {
    buf: &'a [u8],
    pos: usize,
}

impl<'a> ByteReader<'a> {
    pub fn new(buf: &'a [u8]) -> Self {
        Self { buf, pos: 0 }
    }

    pub fn is_done(&self) -> bool {
        self.pos >= self.buf.len()
    }

    pub fn ensure_done(&self, context: &str) -> Result<()> {
        if self.is_done() {
            Ok(())
        } else {
            Err(Error::BadRequest(format!(
                "trailing bytes in {context} ({} extra)",
                self.buf.len() - self.pos
            )))
        }
    }

    fn take(&mut self, len: usize) -> Result<&'a [u8]> {
        let end = self
            .pos
            .checked_add(len)
            .ok_or_else(|| Error::BadRequest("binary reader overflow".into()))?;
        if end > self.buf.len() {
            return Err(Error::BadRequest(
                "truncated binary component payload".into(),
            ));
        }
        let slice = &self.buf[self.pos..end];
        self.pos = end;
        Ok(slice)
    }

    pub fn u8(&mut self) -> Result<u8> {
        Ok(self.take(1)?[0])
    }

    pub fn bool(&mut self) -> Result<bool> {
        match self.u8()? {
            0 => Ok(false),
            1 => Ok(true),
            _ => Err(Error::BadRequest(
                "invalid boolean byte in component".into(),
            )),
        }
    }

    pub fn u16(&mut self) -> Result<u16> {
        let b = self.take(2)?;
        Ok(u16::from_le_bytes([b[0], b[1]]))
    }

    pub fn i16(&mut self) -> Result<i16> {
        let b = self.take(2)?;
        Ok(i16::from_le_bytes([b[0], b[1]]))
    }

    pub fn u32(&mut self) -> Result<u32> {
        let b = self.take(4)?;
        Ok(u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
    }

    pub fn f64(&mut self) -> Result<f64> {
        let b = self.take(8)?;
        let val = f64::from_le_bytes([b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7]]);
        if !val.is_finite() {
            return Err(Error::BadRequest("non-finite float in component".into()));
        }
        Ok(val)
    }

    pub fn varint(&mut self) -> Result<usize> {
        let mut result: u64 = 0;
        let mut shift: u32 = 0;
        for _ in 0..6 {
            let b = self.u8()?;
            result |= u64::from(b & 0x7f) << shift;
            if (b & 0x80) == 0 {
                return usize::try_from(result)
                    .map_err(|_| Error::BadRequest("varint exceeds usize".into()));
            }
            shift += 7;
        }
        Err(Error::BadRequest("malformed varint in component".into()))
    }

    pub fn zigzag(&mut self) -> Result<i64> {
        let n = self.varint()? as u64;
        if n.is_multiple_of(2) {
            Ok((n / 2) as i64)
        } else {
            Ok(-(n.div_ceil(2) as i64))
        }
    }

    pub fn norm16(&mut self) -> Result<f64> {
        let q = self.u16()?;
        if q > QUANT_STEPS {
            return Err(Error::BadRequest("out-of-range quantized control".into()));
        }
        Ok(f64::from(q) / f64::from(QUANT_STEPS))
    }

    pub fn signed16(&mut self) -> Result<f64> {
        let q = self.i16()?;
        if q < -SIGNED_STEPS {
            return Err(Error::BadRequest("out-of-range signed control".into()));
        }
        Ok(f64::from(q) / f64::from(SIGNED_STEPS))
    }

    pub fn range16(&mut self, lo: f64, hi: f64) -> Result<f64> {
        Ok(lo + self.norm16()? * (hi - lo))
    }

    pub fn bytes(&mut self, max_len: usize) -> Result<&'a [u8]> {
        let len = self.varint()?;
        if len > max_len {
            return Err(Error::BadRequest(
                "field exceeds maximum byte length".into(),
            ));
        }
        self.take(len)
    }

    pub fn str(&mut self, max_len: usize) -> Result<String> {
        let slice = self.bytes(max_len)?;
        std::str::from_utf8(slice)
            .map(str::to_owned)
            .map_err(|_| Error::BadRequest("invalid UTF-8 string in component".into()))
    }

    pub fn enum_or_str<T: AsRef<str>>(&mut self, table: &[T]) -> Result<String> {
        let code = self.u8()?;
        if code == ESCAPE_CODE {
            return self.str(256);
        }
        let idx = usize::from(code);
        table
            .get(idx)
            .map(|v| v.as_ref().to_owned())
            .ok_or_else(|| Error::BadRequest("unknown dictionary code in component".into()))
    }

    pub fn curve_points(&mut self, c_max: f64) -> Result<usize> {
        let count = self.varint()?;
        if !(2..=2048).contains(&count) {
            return Err(Error::BadRequest("invalid curve point count".into()));
        }
        for i in 0..count {
            if i > 0 && i + 1 < count {
                let _ = self.norm16()?;
            }
            let _ = self.norm16()?;
            if self.bool()? {
                let _ = self.range16(0.1, c_max)?;
            }
        }
        Ok(count)
    }

    pub fn value(&mut self, depth: usize) -> Result<Value> {
        if depth > 8 {
            return Err(Error::BadRequest("value nesting too deep".into()));
        }
        match self.u8()? {
            0 | 1 => Ok(Value::Null),
            2 => Ok(Value::Bool(false)),
            3 => Ok(Value::Bool(true)),
            4 => Ok(Value::from(self.zigzag()?)),
            5 => Ok(Value::from(self.f64()?)),
            6 => Ok(Value::String(self.str(16384)?)),
            7 => self.read_array_value(depth),
            8 => self.read_object_value(depth),
            _ => Err(Error::BadRequest(
                "unknown tagged value in component".into(),
            )),
        }
    }

    fn read_array_value(&mut self, depth: usize) -> Result<Value> {
        let len = self.varint()?;
        if len > 4096 {
            return Err(Error::BadRequest("tagged array too large".into()));
        }
        let mut out = Vec::with_capacity(len.min(64));
        for _ in 0..len {
            out.push(self.value(depth + 1)?);
        }
        Ok(Value::Array(out))
    }

    fn read_object_value(&mut self, depth: usize) -> Result<Value> {
        let len = self.varint()?;
        if len > 256 {
            return Err(Error::BadRequest("tagged object too large".into()));
        }
        let mut map = Map::new();
        for _ in 0..len {
            let key = self.str(128)?;
            if matches!(key.as_str(), "__proto__" | "prototype" | "constructor") {
                return Err(Error::BadRequest(
                    "forbidden property name in component".into(),
                ));
            }
            let val = self.value(depth + 1)?;
            reject_embedded_pcm_field(&key, &val)?;
            map.insert(key, val);
        }
        Ok(Value::Object(map))
    }
}

fn reject_embedded_pcm_field(key: &str, val: &Value) -> Result<()> {
    let is_pcm_key = matches!(key, "pcm" | "audioData" | "wav" | "samples")
        && matches!(val, Value::Array(arr) if arr.len() > 64);
    if is_pcm_key {
        return Err(Error::BadRequest(
            "custom recorded PCM audio is not supported in catalog items".into(),
        ));
    }
    Ok(())
}
