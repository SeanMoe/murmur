use rdev::{Button, Event, EventType, Key};
use serde::Serialize;
use std::sync::{
    atomic::{AtomicBool, AtomicU32, Ordering},
    mpsc::{self, Sender},
    Arc, Mutex,
};
use std::thread;
use tauri::{AppHandle, Emitter, Manager};

const MOD_CTRL: u8 = 1 << 0;
const MOD_SHIFT: u8 = 1 << 1;
const MOD_ALT: u8 = 1 << 2;
const MOD_META: u8 = 1 << 3;

const ENABLED_BIT: u32 = 1 << 24;
const TRIGGER_MASK: u32 = 0xFFFF;
const MODS_SHIFT: u32 = 16;
const MODS_MASK: u32 = 0x0F;

#[derive(Clone, Serialize)]
pub struct PttPayload {
    pub active: bool,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PttStatus {
    pub active: bool,
    pub listener_error: Option<String>,
}

/// Shared state for the global Push-to-Talk listener.
///
/// The hot input hook path reads only `binding` (`AtomicU32`) and `last_active` (`AtomicBool`)
/// and sends transitions over a channel so the OS low-level input hook never blocks or allocates.
pub struct PttState {
    binding: Arc<AtomicU32>,
    last_active: Arc<AtomicBool>,
    emitter_tx: Mutex<Option<Sender<bool>>>,
    listener_error: Arc<Mutex<Option<String>>>,
}

impl Default for PttState {
    fn default() -> Self {
        Self {
            binding: Arc::new(AtomicU32::new(0)),
            last_active: Arc::new(AtomicBool::new(false)),
            emitter_tx: Mutex::new(None),
            listener_error: Arc::new(Mutex::new(None)),
        }
    }
}

/// Compact, Copy representation of every supported browser `KeyboardEvent.code` and mouse button.
/// Discriminants are strictly `< 192` so all currently held inputs fit in a 24-byte stack bitset.
#[repr(u16)]
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum InputCode {
    // Letters (0..26)
    KeyA = 0,
    KeyB,
    KeyC,
    KeyD,
    KeyE,
    KeyF,
    KeyG,
    KeyH,
    KeyI,
    KeyJ,
    KeyK,
    KeyL,
    KeyM,
    KeyN,
    KeyO,
    KeyP,
    KeyQ,
    KeyR,
    KeyS,
    KeyT,
    KeyU,
    KeyV,
    KeyW,
    KeyX,
    KeyY,
    KeyZ,

    // Top-row digits (26..36)
    Digit0,
    Digit1,
    Digit2,
    Digit3,
    Digit4,
    Digit5,
    Digit6,
    Digit7,
    Digit8,
    Digit9,

    // Function keys (36..48)
    F1,
    F2,
    F3,
    F4,
    F5,
    F6,
    F7,
    F8,
    F9,
    F10,
    F11,
    F12,

    // Modifiers (48..56)
    ShiftLeft,
    ShiftRight,
    ControlLeft,
    ControlRight,
    AltLeft,
    AltRight,
    MetaLeft,
    MetaRight,

    // Standard keys (56..87)
    Space,
    Tab,
    Enter,
    Escape,
    Backspace,
    CapsLock,
    Backquote,
    Minus,
    Equal,
    BracketLeft,
    BracketRight,
    Backslash,
    IntlBackslash,
    Semicolon,
    Quote,
    Comma,
    Period,
    Slash,
    Insert,
    Delete,
    Home,
    End,
    PageUp,
    PageDown,
    ArrowUp,
    ArrowDown,
    ArrowLeft,
    ArrowRight,
    PrintScreen,
    ScrollLock,
    Pause,
    NumLock,

    // Numpad (88..104)
    Numpad0,
    Numpad1,
    Numpad2,
    Numpad3,
    Numpad4,
    Numpad5,
    Numpad6,
    Numpad7,
    Numpad8,
    Numpad9,
    NumpadAdd,
    NumpadSubtract,
    NumpadMultiply,
    NumpadDivide,
    NumpadDecimal,
    NumpadEnter,

    // Mouse buttons (104..109)
    Mouse0,
    Mouse1,
    Mouse2,
    Mouse3,
    Mouse4,
}

impl InputCode {
    pub fn from_browser_code(code: &str) -> Option<Self> {
        use InputCode::*;
        Some(match code {
            "KeyA" => KeyA,
            "KeyB" => KeyB,
            "KeyC" => KeyC,
            "KeyD" => KeyD,
            "KeyE" => KeyE,
            "KeyF" => KeyF,
            "KeyG" => KeyG,
            "KeyH" => KeyH,
            "KeyI" => KeyI,
            "KeyJ" => KeyJ,
            "KeyK" => KeyK,
            "KeyL" => KeyL,
            "KeyM" => KeyM,
            "KeyN" => KeyN,
            "KeyO" => KeyO,
            "KeyP" => KeyP,
            "KeyQ" => KeyQ,
            "KeyR" => KeyR,
            "KeyS" => KeyS,
            "KeyT" => KeyT,
            "KeyU" => KeyU,
            "KeyV" => KeyV,
            "KeyW" => KeyW,
            "KeyX" => KeyX,
            "KeyY" => KeyY,
            "KeyZ" => KeyZ,

            "Digit0" => Digit0,
            "Digit1" => Digit1,
            "Digit2" => Digit2,
            "Digit3" => Digit3,
            "Digit4" => Digit4,
            "Digit5" => Digit5,
            "Digit6" => Digit6,
            "Digit7" => Digit7,
            "Digit8" => Digit8,
            "Digit9" => Digit9,

            "F1" => F1,
            "F2" => F2,
            "F3" => F3,
            "F4" => F4,
            "F5" => F5,
            "F6" => F6,
            "F7" => F7,
            "F8" => F8,
            "F9" => F9,
            "F10" => F10,
            "F11" => F11,
            "F12" => F12,

            "ShiftLeft" => ShiftLeft,
            "ShiftRight" => ShiftRight,
            "ControlLeft" => ControlLeft,
            "ControlRight" => ControlRight,
            "AltLeft" => AltLeft,
            "AltRight" => AltRight,
            "MetaLeft" => MetaLeft,
            "MetaRight" => MetaRight,

            "Space" => Space,
            "Tab" => Tab,
            "Enter" => Enter,
            "Escape" => Escape,
            "Backspace" => Backspace,
            "CapsLock" => CapsLock,
            "Backquote" => Backquote,
            "Minus" => Minus,
            "Equal" => Equal,
            "BracketLeft" => BracketLeft,
            "BracketRight" => BracketRight,
            "Backslash" => Backslash,
            "IntlBackslash" => IntlBackslash,
            "Semicolon" => Semicolon,
            "Quote" => Quote,
            "Comma" => Comma,
            "Period" => Period,
            "Slash" => Slash,
            "Insert" => Insert,
            "Delete" => Delete,
            "Home" => Home,
            "End" => End,
            "PageUp" => PageUp,
            "PageDown" => PageDown,
            "ArrowUp" => ArrowUp,
            "ArrowDown" => ArrowDown,
            "ArrowLeft" => ArrowLeft,
            "ArrowRight" => ArrowRight,
            "PrintScreen" => PrintScreen,
            "ScrollLock" => ScrollLock,
            "Pause" => Pause,
            "NumLock" => NumLock,

            "Numpad0" => Numpad0,
            "Numpad1" => Numpad1,
            "Numpad2" => Numpad2,
            "Numpad3" => Numpad3,
            "Numpad4" => Numpad4,
            "Numpad5" => Numpad5,
            "Numpad6" => Numpad6,
            "Numpad7" => Numpad7,
            "Numpad8" => Numpad8,
            "Numpad9" => Numpad9,
            "NumpadAdd" => NumpadAdd,
            "NumpadSubtract" => NumpadSubtract,
            "NumpadMultiply" => NumpadMultiply,
            "NumpadDivide" => NumpadDivide,
            "NumpadDecimal" => NumpadDecimal,
            "NumpadEnter" => NumpadEnter,

            "Mouse0" => Mouse0,
            "Mouse1" => Mouse1,
            "Mouse2" => Mouse2,
            "Mouse3" => Mouse3,
            "Mouse4" => Mouse4,

            _ => return None,
        })
    }

    #[inline]
    pub fn from_rdev_key(key: Key) -> Option<Self> {
        use InputCode::*;
        Some(match key {
            Key::KeyA => KeyA,
            Key::KeyB => KeyB,
            Key::KeyC => KeyC,
            Key::KeyD => KeyD,
            Key::KeyE => KeyE,
            Key::KeyF => KeyF,
            Key::KeyG => KeyG,
            Key::KeyH => KeyH,
            Key::KeyI => KeyI,
            Key::KeyJ => KeyJ,
            Key::KeyK => KeyK,
            Key::KeyL => KeyL,
            Key::KeyM => KeyM,
            Key::KeyN => KeyN,
            Key::KeyO => KeyO,
            Key::KeyP => KeyP,
            Key::KeyQ => KeyQ,
            Key::KeyR => KeyR,
            Key::KeyS => KeyS,
            Key::KeyT => KeyT,
            Key::KeyU => KeyU,
            Key::KeyV => KeyV,
            Key::KeyW => KeyW,
            Key::KeyX => KeyX,
            Key::KeyY => KeyY,
            Key::KeyZ => KeyZ,

            Key::Num0 => Digit0,
            Key::Num1 => Digit1,
            Key::Num2 => Digit2,
            Key::Num3 => Digit3,
            Key::Num4 => Digit4,
            Key::Num5 => Digit5,
            Key::Num6 => Digit6,
            Key::Num7 => Digit7,
            Key::Num8 => Digit8,
            Key::Num9 => Digit9,

            Key::F1 => F1,
            Key::F2 => F2,
            Key::F3 => F3,
            Key::F4 => F4,
            Key::F5 => F5,
            Key::F6 => F6,
            Key::F7 => F7,
            Key::F8 => F8,
            Key::F9 => F9,
            Key::F10 => F10,
            Key::F11 => F11,
            Key::F12 => F12,

            Key::ShiftLeft => ShiftLeft,
            Key::ShiftRight => ShiftRight,
            Key::ControlLeft => ControlLeft,
            Key::ControlRight => ControlRight,
            Key::Alt => AltLeft,
            Key::AltGr => AltRight,
            Key::MetaLeft => MetaLeft,
            Key::MetaRight => MetaRight,

            Key::Space => Space,
            Key::Tab => Tab,
            Key::Return => Enter,
            Key::Escape => Escape,
            Key::Backspace => Backspace,
            Key::CapsLock => CapsLock,
            Key::BackQuote => Backquote,
            Key::Minus => Minus,
            Key::Equal => Equal,
            Key::LeftBracket => BracketLeft,
            Key::RightBracket => BracketRight,
            Key::BackSlash => Backslash,
            Key::IntlBackslash => IntlBackslash,
            Key::SemiColon => Semicolon,
            Key::Quote => Quote,
            Key::Comma => Comma,
            Key::Dot => Period,
            Key::Slash => Slash,
            Key::Insert => Insert,
            Key::Delete => Delete,
            Key::Home => Home,
            Key::End => End,
            Key::PageUp => PageUp,
            Key::PageDown => PageDown,
            Key::UpArrow => ArrowUp,
            Key::DownArrow => ArrowDown,
            Key::LeftArrow => ArrowLeft,
            Key::RightArrow => ArrowRight,
            Key::PrintScreen => PrintScreen,
            Key::ScrollLock => ScrollLock,
            Key::Pause => Pause,
            Key::NumLock => NumLock,

            Key::Kp0 => Numpad0,
            Key::Kp1 => Numpad1,
            Key::Kp2 => Numpad2,
            Key::Kp3 => Numpad3,
            Key::Kp4 => Numpad4,
            Key::Kp5 => Numpad5,
            Key::Kp6 => Numpad6,
            Key::Kp7 => Numpad7,
            Key::Kp8 => Numpad8,
            Key::Kp9 => Numpad9,
            Key::KpPlus => NumpadAdd,
            Key::KpMinus => NumpadSubtract,
            Key::KpMultiply => NumpadMultiply,
            Key::KpDivide => NumpadDivide,
            Key::KpDelete => NumpadDecimal,
            Key::KpReturn => NumpadEnter,

            _ => return None,
        })
    }

    #[inline]
    pub fn from_rdev_button(button: Button) -> Option<Self> {
        use InputCode::*;
        match button {
            Button::Left => Some(Mouse0),
            Button::Middle => Some(Mouse1),
            Button::Right => Some(Mouse2),
            // OS-specific XButton / side-button codes reported by rdev 0.5:
            // - Windows: HIWORD(mouseData) -> XBUTTON1 = 1 (Back/Mouse3), XBUTTON2 = 2 (Forward/Mouse4)
            // - macOS: CGEvent buttonNumber -> 3 (Back/Mouse3), 4 (Forward/Mouse4)
            // - Linux X11: button detail -> 8 (Back/Mouse3), 9 (Forward/Mouse4)
            #[cfg(target_os = "windows")]
            Button::Unknown(1) => Some(Mouse3),
            #[cfg(target_os = "windows")]
            Button::Unknown(2) => Some(Mouse4),
            #[cfg(target_os = "macos")]
            Button::Unknown(3) => Some(Mouse3),
            #[cfg(target_os = "macos")]
            Button::Unknown(4) => Some(Mouse4),
            #[cfg(target_os = "linux")]
            Button::Unknown(8) => Some(Mouse3),
            #[cfg(target_os = "linux")]
            Button::Unknown(9) => Some(Mouse4),
            _ => None,
        }
    }
}

/// Fixed 192-bit stack bitset tracking all currently pressed keys and mouse buttons.
/// Zero heap allocations, O(1) insert/remove/check.
#[derive(Default)]
struct KeyBitset([u64; 3]);

impl KeyBitset {
    #[inline]
    fn set(&mut self, code: InputCode) {
        let idx = code as usize;
        self.0[idx >> 6] |= 1u64 << (idx & 63);
    }

    #[inline]
    fn clear(&mut self, code: InputCode) {
        let idx = code as usize;
        self.0[idx >> 6] &= !(1u64 << (idx & 63));
    }

    #[inline]
    fn contains_raw(&self, idx: usize) -> bool {
        let word = idx >> 6;
        word < self.0.len() && (self.0[word] & (1u64 << (idx & 63))) != 0
    }

    #[inline]
    fn contains(&self, code: InputCode) -> bool {
        self.contains_raw(code as usize)
    }

    #[inline]
    fn has_mods(&self, mods_mask: u8) -> bool {
        if mods_mask == 0 {
            return true;
        }
        if (mods_mask & MOD_CTRL) != 0
            && !(self.contains(InputCode::ControlLeft) || self.contains(InputCode::ControlRight))
        {
            return false;
        }
        if (mods_mask & MOD_SHIFT) != 0
            && !(self.contains(InputCode::ShiftLeft) || self.contains(InputCode::ShiftRight))
        {
            return false;
        }
        if (mods_mask & MOD_ALT) != 0
            && !(self.contains(InputCode::AltLeft) || self.contains(InputCode::AltRight))
        {
            return false;
        }
        if (mods_mask & MOD_META) != 0
            && !(self.contains(InputCode::MetaLeft) || self.contains(InputCode::MetaRight))
        {
            return false;
        }
        true
    }

    #[inline]
    fn matches_packed(&self, packed: u32) -> bool {
        if (packed & ENABLED_BIT) == 0 {
            return false;
        }
        let trigger_idx = (packed & TRIGGER_MASK) as usize;
        let mods_mask = ((packed >> MODS_SHIFT) & MODS_MASK) as u8;
        self.contains_raw(trigger_idx) && self.has_mods(mods_mask)
    }
}

/// Packs a Murmur binding string (e.g. `"Space"`, `"Ctrl+Shift+KeyV"`, `"ShiftRight"`, `"Mouse3"`)
/// into a single `u32` suitable for lock-free atomic reads on the OS input hook thread.
/// Returns `0` when empty or unparseable (disabling PTT).
pub fn parse_binding(raw: &str) -> u32 {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return 0;
    }

    let mut parts = trimmed.split('+').filter(|p| !p.is_empty()).peekable();
    let mut mods_mask: u8 = 0;
    let mut trigger_str: Option<&str> = None;

    while let Some(part) = parts.next() {
        if parts.peek().is_none() {
            trigger_str = Some(part);
        } else {
            match part {
                "Ctrl" => mods_mask |= MOD_CTRL,
                "Shift" => mods_mask |= MOD_SHIFT,
                "Alt" => mods_mask |= MOD_ALT,
                "Meta" => mods_mask |= MOD_META,
                _ => {}
            }
        }
    }

    let Some(trigger) = trigger_str.and_then(InputCode::from_browser_code) else {
        return 0;
    };

    ENABLED_BIT | ((mods_mask as u32) << MODS_SHIFT) | (trigger as u16 as u32)
}

#[tauri::command]
pub fn set_ptt_binding(binding: String, state: tauri::State<'_, PttState>) {
    let packed = parse_binding(&binding);
    state.binding.store(packed, Ordering::Release);

    // If PTT was currently active and the binding changed or was cleared, force-release
    // immediately so the mic can never get stuck open.
    if state.last_active.swap(false, Ordering::AcqRel) {
        if let Ok(guard) = state.emitter_tx.lock() {
            if let Some(tx) = guard.as_ref() {
                let _ = tx.send(false);
            }
        }
    }
}

#[tauri::command]
pub fn get_ptt_status(state: tauri::State<'_, PttState>) -> PttStatus {
    let listener_error = state
        .listener_error
        .lock()
        .ok()
        .and_then(|g| g.clone());
    PttStatus {
        active: state.last_active.load(Ordering::Acquire),
        listener_error,
    }
}

pub fn spawn_listener(app_handle: AppHandle) {
    let state = app_handle.state::<PttState>();
    let binding = Arc::clone(&state.binding);
    let last_active = Arc::clone(&state.last_active);
    let listener_error = Arc::clone(&state.listener_error);

    let (tx, rx) = mpsc::channel::<bool>();
    if let Ok(mut guard) = state.emitter_tx.lock() {
        *guard = Some(tx.clone());
    }

    // Dedicated emitter thread: sleeps at 0% CPU until an actual false<->true PTT transition occurs,
    // keeping IPC serialization completely off the OS low-level input hook thread.
    let emit_handle = app_handle.clone();
    let _ = thread::Builder::new()
        .name("murmur-ptt-emitter".into())
        .spawn(move || {
            while let Ok(active) = rx.recv() {
                let _ = emit_handle.emit("ptt-state", PttPayload { active });
            }
        });

    // Dedicated OS global input hook thread.
    let _ = thread::Builder::new()
        .name("murmur-ptt-hook".into())
        .spawn(move || {
            let mut pressed = KeyBitset::default();

            let result = rdev::listen(move |event: Event| {
                // Fast-path exit for high-frequency pointer motion / scroll events (1000Hz+ mice).
                match event.event_type {
                    EventType::MouseMove { .. } | EventType::Wheel { .. } => return,
                    EventType::KeyPress(key) => {
                        let Some(code) = InputCode::from_rdev_key(key) else {
                            return;
                        };
                        pressed.set(code);
                    }
                    EventType::KeyRelease(key) => {
                        let Some(code) = InputCode::from_rdev_key(key) else {
                            return;
                        };
                        pressed.clear(code);
                    }
                    EventType::ButtonPress(button) => {
                        let Some(code) = InputCode::from_rdev_button(button) else {
                            return;
                        };
                        pressed.set(code);
                    }
                    EventType::ButtonRelease(button) => {
                        let Some(code) = InputCode::from_rdev_button(button) else {
                            return;
                        };
                        pressed.clear(code);
                    }
                }

                let packed = binding.load(Ordering::Acquire);
                let now_active = pressed.matches_packed(packed);

                if now_active != last_active.load(Ordering::Relaxed)
                    && last_active.swap(now_active, Ordering::AcqRel) != now_active
                {
                    let _ = tx.send(now_active);
                }
            });

            if let Err(err) = result {
                let msg = format!("{err:?}");
                if let Ok(mut guard) = listener_error.lock() {
                    *guard = Some(msg);
                }
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn empty_and_unknown_bindings_disable_ptt() {
        assert_eq!(parse_binding(""), 0);
        assert_eq!(parse_binding("   "), 0);
        assert_eq!(parse_binding("UnknownKeyXYZ"), 0);

        let mut bits = KeyBitset::default();
        bits.set(InputCode::Space);
        assert!(!bits.matches_packed(0));
    }

    #[test]
    fn single_key_activation_and_release() {
        let packed = parse_binding("Space");
        assert_ne!(packed, 0);

        let mut bits = KeyBitset::default();
        assert!(!bits.matches_packed(packed));

        bits.set(InputCode::Space);
        assert!(bits.matches_packed(packed));

        // Repeated press keeps active true
        bits.set(InputCode::Space);
        assert!(bits.matches_packed(packed));

        bits.clear(InputCode::Space);
        assert!(!bits.matches_packed(packed));
    }

    #[test]
    fn standalone_modifier_distinguishes_left_and_right() {
        let packed = parse_binding("ShiftRight");
        let mut bits = KeyBitset::default();

        bits.set(InputCode::ShiftLeft);
        assert!(!bits.matches_packed(packed));

        bits.set(InputCode::ShiftRight);
        assert!(bits.matches_packed(packed));

        bits.clear(InputCode::ShiftRight);
        assert!(!bits.matches_packed(packed));
    }

    #[test]
    fn modifier_combo_requires_all_modifiers_and_trigger() {
        let packed = parse_binding("Ctrl+Shift+KeyV");
        let mut bits = KeyBitset::default();

        bits.set(InputCode::KeyV);
        assert!(!bits.matches_packed(packed));

        bits.set(InputCode::ControlLeft);
        assert!(!bits.matches_packed(packed));

        bits.set(InputCode::ShiftRight);
        assert!(bits.matches_packed(packed));

        // Releasing a required modifier releases PTT even while trigger is still held
        bits.clear(InputCode::ControlLeft);
        assert!(!bits.matches_packed(packed));

        // Right Ctrl also satisfies logical Ctrl modifier
        bits.set(InputCode::ControlRight);
        assert!(bits.matches_packed(packed));
    }

    #[test]
    fn mouse_buttons_and_mouse_combos_work() {
        let side_btn = parse_binding("Mouse3");
        let ctrl_side_btn = parse_binding("Ctrl+Mouse4");
        let mut bits = KeyBitset::default();

        bits.set(InputCode::Mouse3);
        assert!(bits.matches_packed(side_btn));
        assert!(!bits.matches_packed(ctrl_side_btn));

        bits.set(InputCode::Mouse4);
        assert!(!bits.matches_packed(ctrl_side_btn));

        bits.set(InputCode::ControlLeft);
        assert!(bits.matches_packed(ctrl_side_btn));

        bits.clear(InputCode::Mouse4);
        assert!(!bits.matches_packed(ctrl_side_btn));
    }
}
