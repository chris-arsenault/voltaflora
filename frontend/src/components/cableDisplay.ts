import { roots } from "../engine/values";
import { domains } from "../engine/bindings";

function note(v: any) {
  const n = Math.round(v),
    c = Math.round((v - n) * 100);
  return (
    roots[((n % 12) + 12) % 12] +
    (Math.floor(n / 12) - 1) +
    (c ? " " + (c > 0 ? "+" : "") + c + "¢" : "")
  );
}
const db = (v: number) => (v > 0 ? (20 * Math.log10(v)).toFixed(1) : "−∞");
const percent = (v: number) => Math.round(100 * v) + "%";
export function reading({ type, values, peak, right, high, rises, vel, pitch, hz }: any) {
  const v = values[0];
  switch (type) {
    case "audio":
      return "Peak  " + db(peak) + " dBFS";
    case "stereo":
      return "L " + db(peak) + "   R " + db(right) + " dBFS";
    case "trigger":
      return (
        rises +
        (rises === 1 ? " pulse" : " pulses") +
        "  ·  " +
        (high ? "High" : "Low") +
        "  ·  since tap"
      );
    case "gate":
      return high ? high + " open" : "Closed";
    case "event":
      return pitch == null
        ? "Waiting for note"
        : note(pitch) + "  ·  " + percent(vel) + "  ·  " + rises + " events since tap";
    case "notes":
    case "pitch": {
      if (!values.length) return "No held notes";
      if (values.length === 1) return note(v) + "  ·  MIDI " + +v.toFixed(2);
      const pitches = [...new Set(values.map(note))];
      return (
        pitches.slice(0, 4).join("  ") + (pitches.length > 4 ? "  +" + (pitches.length - 4) : "")
      );
    }
    case "buffer":
      return "256 samples  ·  " + db(peak) + " dBFS";
    case "spectrum":
      return v ? "Peak  " + Math.round(hz) + " Hz  ·  " + v.toFixed(3) : "Silent";
    case "excitation":
      return v + " lanes  ·  " + db(peak) + " dBFS";
  }
  if (!values.length) return "No held voices";
  const fmt = (x: any) =>
    type === "velocity"
      ? percent(x)
      : type === "hz"
        ? x.toFixed(1) + " Hz"
        : type === "integer"
          ? String(x)
          : x.toFixed(3);
  const lo = fmt(Math.min(...values)),
    hi = fmt(Math.max(...values));
  return lo === hi ? lo : lo + " … " + hi;
}
function level({ type, values, peak }: any) {
  if (type === "excitation") return Math.sqrt(peak);
  if (["trigger", "gate", "event"].includes(type)) return peak;
  const [a, b] = type === "notes" ? [0, 127] : domains[type].range;
  return values.length ? (Math.max(...values) - a) / (b - a) : 0;
}

// History is a short envelope sampled at the meter report rate.
export function displayMeter(container: any, color: string) {
  const div = document.createElement("div");
  div.className = "cableMeter";
  div.innerHTML = '<canvas width="460" height="56" aria-hidden="true"></canvas><output></output>';
  container.insertBefore(div, container.querySelector(".hintGestures"));
  const out = div.querySelector("output")!,
    ctx = div.querySelector("canvas")!.getContext("2d")!,
    history: any[] = [];
  function label(s: any) {
    if (out.textContent !== s) out.textContent = s;
  }
  return (data: any, status: any) => {
    if (!data) {
      label(status);
      history.length = 0;
      ctx.clearRect(0, 0, 460, 56);
      return;
    }

    label(reading(data));
    ctx.clearRect(0, 0, 460, 56);
    ctx.strokeStyle = color;
    ctx.lineWidth = 3;
    ctx.lineJoin = "round";
    if (data.wave) {
      const plot = (wave: any, y: any, h: number) => {
        ctx.beginPath();
        for (let j = 0; j < 256; j++)
          ctx.lineTo(j * 1.8, y - h * Math.max(-1, Math.min(1, wave[(j + data.start) & 255])));
        ctx.stroke();
      };
      ctx.lineWidth = 2;
      if (data.waveR) {
        plot(data.wave, 14, 12);
        plot(data.waveR, 42, 12);
      } else plot(data.wave, 28, 25);
      return;
    }
    history.push(Math.min(1, Math.max(0, level(data))));
    if (history.length > 50) history.shift();
    ctx.beginPath();
    history.forEach((n, i) => ctx.lineTo(457 - (history.length - i - 1) * 9.25, 51 - 46 * n));
    ctx.stroke();
  };
}
