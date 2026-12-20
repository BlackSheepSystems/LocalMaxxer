use super::{Item, View, STOP};
use std::ffi::c_void;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;

pub type Key = u32;

type Ref = *const c_void;

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct Point {
    x: f64,
    y: f64,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct Size {
    w: f64,
    h: f64,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct Rect {
    o: Point,
    s: Size,
}

#[repr(C)]
struct Range {
    loc: isize,
    len: isize,
}

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    fn CFStringCreateWithBytes(alloc: Ref, bytes: *const u8, len: isize, enc: u32, ext: u8) -> Ref;
    fn CFStringGetLength(s: Ref) -> isize;
    fn CFStringGetCharacters(s: Ref, range: Range, buf: *mut u16);
    fn CFGetTypeID(t: Ref) -> usize;
    fn CFStringGetTypeID() -> usize;
    fn CFArrayGetTypeID() -> usize;
    fn CFBooleanGetTypeID() -> usize;
    fn CFArrayGetCount(a: Ref) -> isize;
    fn CFArrayGetValueAtIndex(a: Ref, i: isize) -> Ref;
    fn CFRelease(t: Ref);
    fn CFRetain(t: Ref) -> Ref;
    fn CFBooleanGetValue(b: Ref) -> u8;
    fn CFDictionaryGetValue(d: Ref, k: Ref) -> Ref;
    fn CFDictionaryCreate(alloc: Ref, keys: *const Ref, values: *const Ref, n: isize, kcb: *const c_void, vcb: *const c_void) -> Ref;
    fn CFNumberGetValue(n: Ref, kind: i32, out: *mut c_void) -> u8;
    fn CFRunLoopGetCurrent() -> Ref;
    fn CFRunLoopAddSource(rl: Ref, src: Ref, mode: Ref);
    fn CFRunLoopRun();
    fn CFMachPortCreateRunLoopSource(alloc: Ref, port: Ref, order: isize) -> Ref;
    static kCFBooleanTrue: Ref;
    static kCFRunLoopCommonModes: Ref;
    static kCFTypeDictionaryKeyCallBacks: u8;
    static kCFTypeDictionaryValueCallBacks: u8;
}

#[link(name = "ApplicationServices", kind = "framework")]
extern "C" {
    fn AXUIElementCreateSystemWide() -> Ref;
    fn AXUIElementCopyAttributeValue(el: Ref, attr: Ref, out: *mut Ref) -> i32;
    fn AXUIElementPerformAction(el: Ref, action: Ref) -> i32;
    fn AXUIElementSetAttributeValue(el: Ref, attr: Ref, value: Ref) -> i32;
    fn AXValueGetValue(v: Ref, kind: u32, out: *mut c_void) -> u8;
    fn AXIsProcessTrustedWithOptions(opts: Ref) -> u8;
    static kAXTrustedCheckOptionPrompt: Ref;
}

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGEventCreateMouseEvent(src: Ref, kind: u32, pt: Point, button: u32) -> Ref;
    fn CGEventCreateKeyboardEvent(src: Ref, key: u16, down: bool) -> Ref;
    fn CGEventKeyboardSetUnicodeString(ev: Ref, len: usize, s: *const u16);
    fn CGEventSetFlags(ev: Ref, flags: u64);
    fn CGEventSetIntegerValueField(ev: Ref, field: u32, v: i64);
    fn CGEventGetIntegerValueField(ev: Ref, field: u32) -> i64;
    fn CGEventPost(tap: u32, ev: Ref);
    fn CGEventCreateScrollWheelEvent(src: Ref, units: u32, count: u32, wheel1: i32, ...) -> Ref;
    fn CGGetActiveDisplayList(max: u32, ids: *mut u32, count: *mut u32) -> i32;
    fn CGDisplayBounds(d: u32) -> Rect;
    fn CGWindowListCopyWindowInfo(opt: u32, rel: u32) -> Ref;
    fn CGEventTapCreate(tap: u32, place: u32, opts: u32, mask: u64, cb: extern "C" fn(Ref, u32, Ref, *mut c_void) -> Ref, info: *mut c_void) -> Ref;
    fn CGEventTapEnable(tap: Ref, enable: bool);
}

const MAGIC: i64 = 0x4c4d584d;
const USER_DATA: u32 = 42;
static ARMED: AtomicBool = AtomicBool::new(false);
static ELEMS: Mutex<Vec<usize>> = Mutex::new(Vec::new());

struct Cf(Ref);

impl Drop for Cf {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe { CFRelease(self.0) };
        }
    }
}

fn cfstr(s: &str) -> Cf {
    Cf(unsafe { CFStringCreateWithBytes(std::ptr::null(), s.as_ptr(), s.len() as isize, 0x0800_0100, 0) })
}

fn string_of(v: Ref) -> Option<String> {
    unsafe {
        if v.is_null() || CFGetTypeID(v) != CFStringGetTypeID() {
            return None;
        }
        let n = CFStringGetLength(v);
        let mut buf = vec![0u16; n.max(0) as usize];
        CFStringGetCharacters(v, Range { loc: 0, len: n }, buf.as_mut_ptr());
        Some(String::from_utf16_lossy(&buf))
    }
}

fn attr(el: Ref, name: &str) -> Cf {
    let key = cfstr(name);
    let mut out: Ref = std::ptr::null();
    unsafe {
        if AXUIElementCopyAttributeValue(el, key.0, &mut out) != 0 {
            return Cf(std::ptr::null());
        }
    }
    Cf(out)
}

fn attr_str(el: Ref, name: &str) -> String {
    string_of(attr(el, name).0).unwrap_or_default()
}

fn attr_bool(el: Ref, name: &str) -> bool {
    let v = attr(el, name);
    unsafe { !v.0.is_null() && CFGetTypeID(v.0) == CFBooleanGetTypeID() && CFBooleanGetValue(v.0) != 0 }
}

fn frame(el: Ref) -> Option<[i32; 4]> {
    let p = attr(el, "AXPosition");
    let s = attr(el, "AXSize");
    if p.0.is_null() || s.0.is_null() {
        return None;
    }
    let mut pt = Point::default();
    let mut sz = Size::default();
    unsafe {
        if AXValueGetValue(p.0, 1, &mut pt as *mut Point as *mut c_void) == 0 || AXValueGetValue(s.0, 2, &mut sz as *mut Size as *mut c_void) == 0 {
            return None;
        }
    }
    Some([pt.x as i32, pt.y as i32, (pt.x + sz.w) as i32, (pt.y + sz.h) as i32])
}

fn children(el: Ref) -> Vec<Ref> {
    let v = attr(el, "AXChildren");
    let mut out = Vec::new();
    unsafe {
        if v.0.is_null() || CFGetTypeID(v.0) != CFArrayGetTypeID() {
            return out;
        }
        let n = CFArrayGetCount(v.0).min(400);
        for i in 0..n {
            let c = CFArrayGetValueAtIndex(v.0, i);
            if !c.is_null() {
                out.push(CFRetain(c));
            }
        }
    }
    out
}

fn trusted(prompt: bool) -> bool {
    unsafe {
        let keys = [kAXTrustedCheckOptionPrompt];
        let vals = [if prompt { kCFBooleanTrue } else { std::ptr::null() }];
        if !prompt {
            return AXIsProcessTrustedWithOptions(std::ptr::null()) != 0;
        }
        let d = Cf(CFDictionaryCreate(std::ptr::null(), keys.as_ptr(), vals.as_ptr(), 1, &kCFTypeDictionaryKeyCallBacks as *const u8 as *const c_void, &kCFTypeDictionaryValueCallBacks as *const u8 as *const c_void));
        AXIsProcessTrustedWithOptions(d.0) != 0
    }
}

fn role_of(r: &str, sub: &str) -> Option<&'static str> {
    Some(match r {
        "AXButton" | "AXDisclosureTriangle" | "AXMenuButton" => "button",
        "AXCheckBox" => "checkbox",
        "AXRadioButton" => if sub == "AXTabButton" { "tab" } else { "radio" },
        "AXPopUpButton" | "AXComboBox" => "combobox",
        "AXTextField" | "AXTextArea" | "AXSearchField" => "field",
        "AXStaticText" => "text",
        "AXLink" => "link",
        "AXImage" => "image",
        "AXMenuItem" | "AXMenuBarItem" => "menuitem",
        "AXSlider" => "slider",
        "AXIncrementor" | "AXStepper" => "spinner",
        "AXCell" => "cell",
        "AXRow" | "AXOutlineRow" => "item",
        "AXWebArea" => "document",
        "AXScrollArea" | "AXSplitGroup" => "pane",
        "AXGroup" => "group",
        _ => return None,
    })
}

fn windows_list() -> Vec<(String, String)> {
    let mut out = Vec::new();
    unsafe {
        let list = Cf(CGWindowListCopyWindowInfo(1 | 16, 0));
        if list.0.is_null() {
            return out;
        }
        let (ko, kn, kl) = (cfstr("kCGWindowOwnerName"), cfstr("kCGWindowName"), cfstr("kCGWindowLayer"));
        for i in 0..CFArrayGetCount(list.0) {
            let d = CFArrayGetValueAtIndex(list.0, i);
            let mut layer: i32 = -1;
            let l = CFDictionaryGetValue(d, kl.0);
            if !l.is_null() {
                CFNumberGetValue(l, 3, &mut layer as *mut i32 as *mut c_void);
            }
            if layer != 0 {
                continue;
            }
            let owner = string_of(CFDictionaryGetValue(d, ko.0)).unwrap_or_default();
            let name = string_of(CFDictionaryGetValue(d, kn.0)).unwrap_or_default();
            if owner.is_empty() || owner == "LocalMaxxer" || owner == "Electron" {
                continue;
            }
            out.push((owner, name));
        }
    }
    out
}

fn desktop() -> ((i32, i32), (i32, i32)) {
    unsafe {
        let mut ids = [0u32; 16];
        let mut n = 0u32;
        CGGetActiveDisplayList(16, ids.as_mut_ptr(), &mut n);
        let (mut l, mut t, mut r, mut b) = (0f64, 0f64, 0f64, 0f64);
        for id in ids.iter().take(n as usize) {
            let rc = CGDisplayBounds(*id);
            l = l.min(rc.o.x);
            t = t.min(rc.o.y);
            r = r.max(rc.o.x + rc.s.w);
            b = b.max(rc.o.y + rc.s.h);
        }
        (((r - l) as i32, (b - t) as i32), (l as i32, t as i32))
    }
}

pub fn real_foreground() -> isize {
    let sys = Cf(unsafe { AXUIElementCreateSystemWide() });
    let app = attr(sys.0, "AXFocusedApplication");
    let name = attr_str(app.0, "AXTitle");
    if name == "LocalMaxxer" || name == "Electron" {
        if let Some((owner, _)) = windows_list().into_iter().next() {
            let _ = std::process::Command::new("open").arg("-a").arg(&owner).status();
            std::thread::sleep(Duration::from_millis(250));
        }
    }
    0
}

pub fn observe() -> Result<View, String> {
    if !trusted(false) && !trusted(true) {
        return Err("PC Maxxer needs Accessibility access on this Mac. Open System Settings → Privacy & Security → Accessibility, turn on LocalMaxxer, then try again.".into());
    }
    let sys = Cf(unsafe { AXUIElementCreateSystemWide() });
    let app = attr(sys.0, "AXFocusedApplication");
    let app_name = attr_str(app.0, "AXTitle");
    let mut win = attr(app.0, "AXFocusedWindow");
    if win.0.is_null() {
        win = attr(app.0, "AXMainWindow");
    }
    let title = {
        let t = attr_str(win.0, "AXTitle");
        if t.is_empty() { app_name.clone() } else if app_name.is_empty() || t.contains(&app_name) { t } else { format!("{t} - {app_name}") }
    };
    let window = frame(win.0).unwrap_or([0, 0, 0, 0]);
    let win_area = ((window[2] - window[0]) * (window[3] - window[1])).max(1);
    let mut items: Vec<Item> = Vec::new();
    let mut keep: Vec<usize> = Vec::new();
    let mut roots: Vec<Ref> = Vec::new();
    let bar = attr(app.0, "AXMenuBar");
    if !bar.0.is_null() {
        for c in children(bar.0) {
            let name = attr_str(c, "AXTitle");
            if let (Some(r), false) = (frame(c), name.is_empty() || name == "Apple") {
                items.push(Item { role: "menuitem", name, rect: r, focused: false, password: false, key: keep.len().to_string() });
                keep.push(c as usize);
            } else {
                unsafe { CFRelease(c) };
            }
        }
    }
    if !win.0.is_null() {
        roots.push(unsafe { CFRetain(win.0) });
    }
    let mut seen = 0usize;
    while let Some(el) = roots.pop() {
        seen += 1;
        if seen > 3000 || STOP.load(Ordering::Relaxed) {
            unsafe { CFRelease(el) };
            continue;
        }
        let role = attr_str(el, "AXRole");
        let sub = attr_str(el, "AXSubrole");
        let mut kept = false;
        if let (Some(r), Some(rect)) = (role_of(&role, &sub), frame(el)) {
            let (w, h) = (rect[2] - rect[0], rect[3] - rect[1]);
            if w > 2 && h > 2 {
                let mut name = attr_str(el, "AXTitle");
                if name.is_empty() {
                    name = attr_str(el, "AXDescription");
                }
                if name.is_empty() && matches!(r, "text" | "field" | "cell") {
                    name = attr_str(el, "AXValue").chars().take(80).collect();
                }
                if name.is_empty() {
                    name = attr_str(el, "AXHelp");
                }
                let name = name.replace(['\n', '\r'], " ").trim().to_string();
                let big = w * h * 10 >= win_area;
                let ok = match r {
                    "text" => !name.is_empty() && name.chars().count() <= 80,
                    "image" => !name.is_empty() || big,
                    "pane" | "group" => big,
                    _ => true,
                };
                if ok && items.len() < 400 {
                    items.push(Item { role: r, name, rect, focused: attr_bool(el, "AXFocused"), password: sub == "AXSecureTextField", key: keep.len().to_string() });
                    keep.push(el as usize);
                    kept = true;
                }
            }
        }
        if !matches!(role.as_str(), "AXStaticText" | "AXImage" | "AXButton" | "AXCheckBox" | "AXRadioButton" | "AXTextField" | "AXSearchField") {
            let mut kids = children(el);
            kids.reverse();
            roots.extend(kids);
        }
        if !kept {
            unsafe { CFRelease(el) };
        }
    }
    {
        let mut old = ELEMS.lock().unwrap_or_else(|e| e.into_inner());
        for p in old.drain(..) {
            unsafe { CFRelease(p as Ref) };
        }
        *old = keep;
    }
    let windows: Vec<String> = windows_list().into_iter().filter(|(o, _)| *o != app_name).map(|(o, n)| if n.is_empty() { o } else { format!("{n} - {o}") }).take(12).collect();
    let (screen, origin) = desktop();
    Ok(View { title, items, windows, screen, origin, window, note: String::new() })
}

fn element(it: &Item) -> Option<Ref> {
    let i: usize = it.key.parse().ok()?;
    ELEMS.lock().unwrap_or_else(|e| e.into_inner()).get(i).map(|p| *p as Ref)
}

pub fn press(it: &Item) -> bool {
    if !matches!(it.role, "button" | "menuitem" | "checkbox" | "radio" | "tab" | "link") {
        return false;
    }
    let Some(el) = element(it) else { return false };
    let act = cfstr("AXPress");
    unsafe { AXUIElementPerformAction(el, act.0) == 0 }
}

pub fn insert(it: &Item, _text: &str) -> bool {
    if let Some(el) = element(it) {
        let k = cfstr("AXFocused");
        unsafe { AXUIElementSetAttributeValue(el, k.0, kCFBooleanTrue) };
    }
    false
}

fn post(ev: Ref) {
    if ev.is_null() {
        return;
    }
    unsafe {
        CGEventSetIntegerValueField(ev, USER_DATA, MAGIC);
        CGEventPost(0, ev);
        CFRelease(ev);
    }
}

fn mouse(kind: u32, x: i32, y: i32, button: u32, clicks: i64) {
    unsafe {
        let ev = CGEventCreateMouseEvent(std::ptr::null(), kind, Point { x: x as f64, y: y as f64 }, button);
        if !ev.is_null() && clicks > 0 {
            CGEventSetIntegerValueField(ev, 1, clicks);
        }
        post(ev);
    }
}

pub fn move_to(x: i32, y: i32) {
    mouse(5, x, y, 0, 0);
}

pub fn click(x: i32, y: i32, button: &str, count: u32) {
    move_to(x, y);
    std::thread::sleep(Duration::from_millis(40));
    let (down, up, b) = match button {
        "right" => (3, 4, 1),
        "middle" => (25, 26, 2),
        _ => (1, 2, 0),
    };
    for i in 1..=count.max(1) {
        mouse(down, x, y, b, i as i64);
        mouse(up, x, y, b, i as i64);
        std::thread::sleep(Duration::from_millis(60));
    }
}

pub fn drag(a: (i32, i32), b: (i32, i32)) {
    move_to(a.0, a.1);
    std::thread::sleep(Duration::from_millis(60));
    mouse(1, a.0, a.1, 0, 1);
    std::thread::sleep(Duration::from_millis(60));
    let steps = ((((b.0 - a.0).pow(2) + (b.1 - a.1).pow(2)) as f32).sqrt() / 12.0).clamp(10.0, 80.0) as i32;
    for s in 1..=steps {
        let k = s as f32 / steps as f32;
        mouse(6, a.0 + ((b.0 - a.0) as f32 * k) as i32, a.1 + ((b.1 - a.1) as f32 * k) as i32, 0, 0);
        std::thread::sleep(Duration::from_millis(10));
    }
    mouse(2, b.0, b.1, 0, 1);
}

pub fn wheel(x: i32, y: i32, amount: i32) {
    move_to(x, y);
    std::thread::sleep(Duration::from_millis(30));
    unsafe { post(CGEventCreateScrollWheelEvent(std::ptr::null(), 1, 1, -amount * 3)) };
}

fn key(code: u16, down: bool, flags: u64) {
    unsafe {
        let ev = CGEventCreateKeyboardEvent(std::ptr::null(), code, down);
        if !ev.is_null() {
            CGEventSetFlags(ev, flags);
        }
        post(ev);
    }
}

pub fn type_text(s: &str) {
    let mut chunk: Vec<u16> = Vec::new();
    let flush = |chunk: &mut Vec<u16>| {
        if chunk.is_empty() {
            return;
        }
        unsafe {
            for down in [true, false] {
                let ev = CGEventCreateKeyboardEvent(std::ptr::null(), 0, down);
                if !ev.is_null() {
                    CGEventKeyboardSetUnicodeString(ev, chunk.len(), chunk.as_ptr());
                }
                post(ev);
            }
        }
        chunk.clear();
        std::thread::sleep(Duration::from_millis(12));
    };
    for ch in s.chars() {
        if STOP.load(Ordering::Relaxed) {
            return;
        }
        if ch == '\r' {
            continue;
        }
        if ch == '\n' || ch == '\t' {
            flush(&mut chunk);
            let code = if ch == '\n' { 36 } else { 48 };
            key(code, true, 0);
            key(code, false, 0);
            std::thread::sleep(Duration::from_millis(10));
            continue;
        }
        let mut u = [0u16; 2];
        chunk.extend_from_slice(ch.encode_utf16(&mut u));
        if chunk.len() >= 16 {
            flush(&mut chunk);
        }
    }
    flush(&mut chunk);
}

pub fn adapt_keys(spec: &str) -> String {
    let low = spec.to_lowercase().replace(' ', "");
    if let Some(rest) = low.strip_prefix("ctrl+").or(low.strip_prefix("control+")) {
        if rest.chars().count() == 1 && "acvxzsonwfptqyr".contains(rest) {
            return format!("cmd+{rest}");
        }
        if rest.starts_with("shift+") && rest.chars().count() == 7 {
            return format!("cmd+{rest}");
        }
    }
    spec.to_string()
}

pub fn vk_of(name: &str) -> Option<Key> {
    let n = name.trim().to_ascii_lowercase();
    Some(match n.as_str() {
        "cmd" | "command" | "win" | "windows" | "super" | "meta" => 55,
        "shift" => 56,
        "alt" | "option" | "opt" => 58,
        "ctrl" | "control" => 59,
        "enter" | "return" => 36,
        "tab" => 48,
        "space" => 49,
        "backspace" => 51,
        "esc" | "escape" => 53,
        "delete" | "del" => 117,
        "home" => 115,
        "end" => 119,
        "pageup" | "pgup" => 116,
        "pagedown" | "pgdn" => 121,
        "left" => 123,
        "right" => 124,
        "down" => 125,
        "up" => 126,
        "f1" => 122,
        "f2" => 120,
        "f3" => 99,
        "f4" => 118,
        "f5" => 96,
        "f6" => 97,
        "f7" => 98,
        "f8" => 100,
        "f9" => 101,
        "f10" => 109,
        "f11" => 103,
        "f12" => 111,
        "plus" | "=" => 24,
        "minus" | "-" => 27,
        _ => {
            let mut cs = n.chars();
            let c = cs.next()?;
            if cs.next().is_some() {
                return None;
            }
            let table = "asdfhgzxcv\0bqweryt123465=97-80]ou[ip\0lj'k;\\,/nm.\0\0`";
            return table.chars().position(|t| t == c && t != '\0').map(|p| p as Key);
        }
    })
}

pub fn chord(keys: &[Key]) {
    let flag = |k: Key| -> u64 {
        match k {
            55 => 0x10_0000,
            56 => 0x2_0000,
            58 => 0x8_0000,
            59 => 0x4_0000,
            _ => 0,
        }
    };
    let mods: Vec<Key> = keys.iter().copied().filter(|k| flag(*k) != 0).collect();
    let main: Vec<Key> = keys.iter().copied().filter(|k| flag(*k) == 0).collect();
    let mut flags = 0u64;
    for m in &mods {
        flags |= flag(*m);
        key(*m as u16, true, flags);
    }
    for k in &main {
        key(*k as u16, true, flags);
        key(*k as u16, false, flags);
    }
    for m in mods.iter().rev() {
        flags &= !flag(*m);
        key(*m as u16, false, flags);
    }
}

pub fn open(target: &str) -> Result<(), String> {
    let t = target.trim();
    let looks_path = t.contains('/') || t.contains(':') || t.contains('.');
    let ok = if looks_path {
        std::process::Command::new("open").arg(t).status().map(|s| s.success()).unwrap_or(false)
    } else {
        let names = match t.to_lowercase().as_str() {
            "notepad" | "text editor" | "editor" => vec!["TextEdit"],
            "calc" | "calculator" => vec!["Calculator"],
            "paint" | "mspaint" | "drawing" => vec!["Preview"],
            "explorer" | "file explorer" | "files" | "finder" => vec!["Finder"],
            "settings" | "system settings" | "control panel" => vec!["System Settings", "System Preferences"],
            "browser" | "edge" | "safari" => vec!["Safari"],
            "chrome" | "google chrome" => vec!["Google Chrome"],
            _ => vec![t],
        };
        names.iter().any(|n| std::process::Command::new("open").arg("-a").arg(n).status().map(|s| s.success()).unwrap_or(false))
    };
    if ok { Ok(()) } else { Err(format!("macOS could not open {t}")) }
}

pub fn focus(title: &str) -> Result<String, String> {
    let want = title.to_lowercase();
    let (owner, name) = windows_list().into_iter().find(|(o, n)| o.to_lowercase().contains(&want) || n.to_lowercase().contains(&want)).ok_or_else(|| format!("no open window matches \"{title}\""))?;
    std::process::Command::new("open").arg("-a").arg(&owner).status().map_err(|e| e.to_string())?;
    Ok(if name.is_empty() { owner } else { format!("{name} - {owner}") })
}

extern "C" fn tap(_proxy: Ref, kind: u32, ev: Ref, info: *mut c_void) -> Ref {
    unsafe {
        if kind == 0xFFFF_FFFE || kind == 0xFFFF_FFFF {
            let t = if info.is_null() { std::ptr::null() } else { *(info as *const usize) as Ref };
            if !t.is_null() {
                CGEventTapEnable(t, true);
            }
            return ev;
        }
        if kind == 10 && ARMED.load(Ordering::Relaxed) && CGEventGetIntegerValueField(ev, 9) == 53 && CGEventGetIntegerValueField(ev, USER_DATA) != MAGIC {
            STOP.store(true, Ordering::SeqCst);
        }
    }
    ev
}

pub fn close(title: &str) -> Result<(String, bool), String> {
    let name = if title.is_empty() { observe()?.title } else { focus(title)? };
    std::thread::sleep(Duration::from_millis(350));
    let keys: Vec<Key> = ["cmd", "q"].iter().filter_map(|k| vk_of(k)).collect();
    chord(&keys);
    std::thread::sleep(Duration::from_millis(900));
    let open = observe().map(|v| v.title == name || v.windows.contains(&name)).unwrap_or(false);
    Ok((name, !open))
}

pub fn start_hook() {
    std::thread::spawn(|| unsafe {
        let slot = Box::into_raw(Box::new(0usize));
        let t = CGEventTapCreate(1, 0, 1, 1 << 10, tap, slot as *mut c_void);
        if t.is_null() {
            return;
        }
        *slot = t as usize;
        let src = CFMachPortCreateRunLoopSource(std::ptr::null(), t, 0);
        CFRunLoopAddSource(CFRunLoopGetCurrent(), src, kCFRunLoopCommonModes);
        CGEventTapEnable(t, true);
        CFRunLoopRun();
    });
}

pub fn post_hook(on: bool) {
    ARMED.store(on, Ordering::SeqCst);
}

pub fn ai_cursor(_: bool) {}
