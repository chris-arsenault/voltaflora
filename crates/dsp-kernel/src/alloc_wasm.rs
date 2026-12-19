//! Segregated free-list global allocator for `wasm32-unknown-unknown`.
//! Recycles freed blocks across structural graph re-traces and slab releases
//! so WASM linear memory stays bounded during long editing sessions.

use core::alloc::{GlobalAlloc, Layout};
use core::arch::wasm32::memory_grow;
use core::cell::UnsafeCell;
use core::ptr;

const WASM_PAGE_BYTES: usize = 65_536;
const NUM_BUCKETS: usize = 16; // 16 B .. 512 KiB power-of-two size classes
const MIN_SHIFT: usize = 4; // 2^4 = 16 bytes minimum block alignment/size

struct FreeNode {
    next: *mut FreeNode,
}

struct ArenaState {
    bump_ptr: usize,
    bump_end: usize,
    buckets: [*mut FreeNode; NUM_BUCKETS],
    large_head: *mut LargeHeader,
}

#[repr(C, align(16))]
struct LargeHeader {
    size: usize,
    next: *mut LargeHeader,
}

pub struct WasmFreeListAlloc {
    state: UnsafeCell<ArenaState>,
}

// Single-threaded AudioWorklet / main-thread WASM instance (no shared threads).
unsafe impl Sync for WasmFreeListAlloc {}

impl WasmFreeListAlloc {
    pub const fn new() -> Self {
        Self {
            state: UnsafeCell::new(ArenaState {
                bump_ptr: 0,
                bump_end: 0,
                buckets: [ptr::null_mut(); NUM_BUCKETS],
                large_head: ptr::null_mut(),
            }),
        }
    }
}

fn bucket_index(req_size: usize, req_align: usize) -> Option<(usize, usize)> {
    let needed = req_size.max(req_align).max(1 << MIN_SHIFT);
    let rounded = needed.checked_next_power_of_two()?;
    let shift = rounded.trailing_zeros() as usize;
    if shift < MIN_SHIFT {
        return Some((0, 1 << MIN_SHIFT));
    }
    let idx = shift - MIN_SHIFT;
    if idx < NUM_BUCKETS {
        Some((idx, rounded))
    } else {
        None
    }
}

unsafe fn carve_from_bump(st: &mut ArenaState, bytes: usize) -> *mut u8 {
    let aligned_start = (st.bump_ptr + 15) & !15;
    let needed_end = match aligned_start.checked_add(bytes) {
        Some(end) => end,
        None => return ptr::null_mut(),
    };
    if needed_end <= st.bump_end {
        st.bump_ptr = needed_end;
        return aligned_start as *mut u8;
    }
    let deficit = needed_end.saturating_sub(st.bump_end);
    let pages = deficit.div_ceil(WASM_PAGE_BYTES).max(4);
    let prev_pages = memory_grow(0, pages);
    if prev_pages == usize::MAX {
        return ptr::null_mut();
    }
    let grown_start = prev_pages * WASM_PAGE_BYTES;
    let grown_end = (prev_pages + pages) * WASM_PAGE_BYTES;
    if st.bump_end == grown_start {
        st.bump_end = grown_end;
        st.bump_ptr = needed_end;
        aligned_start as *mut u8
    } else {
        let start = (grown_start + 15) & !15;
        st.bump_ptr = start + bytes;
        st.bump_end = grown_end;
        start as *mut u8
    }
}

unsafe fn alloc_large(st: &mut ArenaState, size: usize, align: usize) -> *mut u8 {
    let eff_align = align.max(16);
    let header_bytes = core::mem::size_of::<LargeHeader>().max(eff_align);
    let total = match size.checked_add(header_bytes) {
        Some(n) => (n + 15) & !15,
        None => return ptr::null_mut(),
    };
    let mut prev: *mut LargeHeader = ptr::null_mut();
    let mut curr = st.large_head;
    while !curr.is_null() {
        let curr_size = unsafe { (*curr).size };
        if curr_size >= total && curr_size <= total.saturating_mul(2) {
            let next = unsafe { (*curr).next };
            if prev.is_null() {
                st.large_head = next;
            } else {
                unsafe { (*prev).next = next };
            }
            return unsafe { (curr as *mut u8).add(header_bytes) };
        }
        prev = curr;
        curr = unsafe { (*curr).next };
    }
    let raw = unsafe { carve_from_bump(st, total + eff_align) };
    if raw.is_null() {
        return ptr::null_mut();
    }
    let payload = ((raw as usize + header_bytes + eff_align - 1) & !(eff_align - 1)) as *mut u8;
    let hdr = unsafe { payload.sub(header_bytes) as *mut LargeHeader };
    unsafe {
        (*hdr).size = total;
        (*hdr).next = ptr::null_mut();
    }
    payload
}

unsafe impl GlobalAlloc for WasmFreeListAlloc {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        let st = unsafe { &mut *self.state.get() };
        if let Some((idx, block_bytes)) = bucket_index(layout.size(), layout.align()) {
            let head = st.buckets[idx];
            if !head.is_null() {
                st.buckets[idx] = unsafe { (*head).next };
                return head as *mut u8;
            }
            unsafe { carve_from_bump(st, block_bytes) }
        } else {
            unsafe { alloc_large(st, layout.size(), layout.align()) }
        }
    }

    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        if ptr.is_null() {
            return;
        }
        let st = unsafe { &mut *self.state.get() };
        if let Some((idx, _)) = bucket_index(layout.size(), layout.align()) {
            let node = ptr as *mut FreeNode;
            unsafe { (*node).next = st.buckets[idx] };
            st.buckets[idx] = node;
        } else {
            let eff_align = layout.align().max(16);
            let header_bytes = core::mem::size_of::<LargeHeader>().max(eff_align);
            let hdr = unsafe { ptr.sub(header_bytes) as *mut LargeHeader };
            unsafe { (*hdr).next = st.large_head };
            st.large_head = hdr;
        }
    }
}
