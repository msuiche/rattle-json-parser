//! A streaming JSON parser for the Node bridge.
//!
//! Input is a whole ECMAScript string as little-endian UTF-16 code units. Output is a
//! tagged binary value stream; the JavaScript side performs Number conversion and value
//! materialization. No recursive type or parser call depends on JSON nesting depth.

use std::io;

const STATUS_OK: u8 = 0;
const STATUS_SYNTAX: u8 = 1;

const TAG_NULL: u8 = 0;
const TAG_FALSE: u8 = 1;
const TAG_TRUE: u8 = 2;
const TAG_NUMBER: u8 = 3;
const TAG_STRING: u8 = 4;
const TAG_ARRAY: u8 = 5;
const TAG_OBJECT: u8 = 6;
const TAG_END: u8 = 7;
const TAG_KEY: u8 = 8;

#[derive(Clone, Copy)]
enum Frame {
    ArrayFirst,
    ArrayAfterValue,
    ArrayAfterComma,
    ObjectFirstKey,
    ObjectAfterCommaKey,
    ObjectValue,
    ObjectAfterValue,
}

struct Parser<'a> {
    input: &'a [u16],
    pos: usize,
    out: Vec<u8>,
}

impl<'a> Parser<'a> {
    fn push_u32(out: &mut Vec<u8>, value: usize) -> Result<(), ()> {
        if value > u32::MAX as usize {
            return Err(());
        }
        out.extend_from_slice(&(value as u32).to_le_bytes());
        Ok(())
    }

    fn span(&mut self, tag: u8, start: usize, end: usize) -> Result<(), ()> {
        self.out.push(tag);
        Self::push_u32(&mut self.out, start)?;
        Self::push_u32(&mut self.out, end)
    }

    fn string_body(&mut self, units: &[u16]) -> Result<(), ()> {
        if units.len() > (u32::MAX as usize) / 2 {
            return Err(());
        }
        Self::push_u32(&mut self.out, units.len() * 2)?;
        let mut at = 0;
        while at < units.len() {
            self.out.extend_from_slice(&units[at].to_le_bytes());
            at += 1;
        }
        Ok(())
    }

    fn skip_ws(&mut self) {
        while self.pos < self.input.len() {
            match self.input[self.pos] {
                0x20 | 0x09 | 0x0a | 0x0d => self.pos += 1,
                _ => break,
            }
        }
    }

    fn hex(unit: u16) -> Option<u16> {
        match unit {
            0x30..=0x39 => Some(unit - 0x30),
            0x41..=0x46 => Some(unit - 0x41 + 10),
            0x61..=0x66 => Some(unit - 0x61 + 10),
            _ => None,
        }
    }

    fn parse_string(&mut self, tag: u8) -> Result<(), ()> {
        let start = self.pos;
        if self.pos >= self.input.len() || self.input[self.pos] != 0x22 {
            return Err(());
        }
        self.pos += 1;
        let mut units = Vec::new();
        loop {
            if self.pos >= self.input.len() {
                return Err(());
            }
            let unit = self.input[self.pos];
            self.pos += 1;
            match unit {
                0x22 => {
                    if tag == TAG_KEY {
                        self.out.push(TAG_KEY);
                    } else {
                        self.span(TAG_STRING, start, self.pos)?;
                    }
                    return self.string_body(&units);
                }
                0x00..=0x1f => return Err(()),
                0x5c => {
                    if self.pos >= self.input.len() {
                        return Err(());
                    }
                    let escaped = self.input[self.pos];
                    self.pos += 1;
                    match escaped {
                        0x22 | 0x5c | 0x2f => units.push(escaped),
                        0x62 => units.push(0x08),
                        0x66 => units.push(0x0c),
                        0x6e => units.push(0x0a),
                        0x72 => units.push(0x0d),
                        0x74 => units.push(0x09),
                        0x75 => {
                            if self.input.len() - self.pos < 4 {
                                return Err(());
                            }
                            let mut decoded = 0u16;
                            let mut count = 0;
                            while count < 4 {
                                let Some(digit) = Self::hex(self.input[self.pos + count]) else {
                                    return Err(());
                                };
                                decoded = decoded * 16 + digit;
                                count += 1;
                            }
                            self.pos += 4;
                            units.push(decoded);
                        }
                        _ => return Err(()),
                    }
                }
                _ => units.push(unit),
            }
        }
    }

    fn consume_ascii(&mut self, text: &[u8]) -> bool {
        if self.input.len() - self.pos < text.len() {
            return false;
        }
        let mut at = 0;
        while at < text.len() {
            if self.input[self.pos + at] != text[at] as u16 {
                return false;
            }
            at += 1;
        }
        self.pos += text.len();
        true
    }

    fn parse_number(&mut self) -> Result<(), ()> {
        let start = self.pos;
        if self.input[self.pos] == 0x2d {
            self.pos += 1;
            if self.pos >= self.input.len() {
                return Err(());
            }
        }

        match self.input[self.pos] {
            0x30 => self.pos += 1,
            0x31..=0x39 => {
                self.pos += 1;
                while self.pos < self.input.len() && matches!(self.input[self.pos], 0x30..=0x39) {
                    self.pos += 1;
                }
            }
            _ => return Err(()),
        }

        if self.pos < self.input.len() && self.input[self.pos] == 0x2e {
            self.pos += 1;
            let digits = self.pos;
            while self.pos < self.input.len() && matches!(self.input[self.pos], 0x30..=0x39) {
                self.pos += 1;
            }
            if self.pos == digits {
                return Err(());
            }
        }

        if self.pos < self.input.len() && matches!(self.input[self.pos], 0x45 | 0x65) {
            self.pos += 1;
            if self.pos < self.input.len() && matches!(self.input[self.pos], 0x2b | 0x2d) {
                self.pos += 1;
            }
            let digits = self.pos;
            while self.pos < self.input.len() && matches!(self.input[self.pos], 0x30..=0x39) {
                self.pos += 1;
            }
            if self.pos == digits {
                return Err(());
            }
        }

        self.span(TAG_NUMBER, start, self.pos)?;
        Self::push_u32(&mut self.out, self.pos - start)?;
        let mut at = start;
        while at < self.pos {
            self.out.push(self.input[at] as u8);
            at += 1;
        }
        Ok(())
    }

    fn parse_document(&mut self) -> Result<(), ()> {
        let mut frames = Vec::new();
        let mut need_value = true;

        loop {
            if need_value {
                if matches!(frames.last(), Some(Frame::ObjectFirstKey | Frame::ObjectAfterCommaKey)) {
                    self.skip_ws();
                    if self.pos < self.input.len()
                        && self.input[self.pos] == 0x7d
                        && matches!(frames.last(), Some(Frame::ObjectFirstKey))
                    {
                        self.pos += 1;
                        self.out.push(TAG_END);
                        frames.pop();
                        need_value = false;
                        continue;
                    }
                    self.parse_string(TAG_KEY)?;
                    self.skip_ws();
                    if self.pos >= self.input.len() || self.input[self.pos] != 0x3a {
                        return Err(());
                    }
                    self.pos += 1;
                    let last = frames.len() - 1;
                    frames[last] = Frame::ObjectValue;
                    continue;
                }

                self.skip_ws();
                if self.pos >= self.input.len() {
                    return Err(());
                }

                if self.input[self.pos] == 0x5d && matches!(frames.last(), Some(Frame::ArrayFirst)) {
                    self.pos += 1;
                    self.out.push(TAG_END);
                    frames.pop();
                    need_value = false;
                    continue;
                }

                match self.input[self.pos] {
                    0x5b => {
                        self.pos += 1;
                        self.out.push(TAG_ARRAY);
                        frames.push(Frame::ArrayFirst);
                        continue;
                    }
                    0x7b => {
                        self.pos += 1;
                        self.out.push(TAG_OBJECT);
                        frames.push(Frame::ObjectFirstKey);
                        continue;
                    }
                    0x22 => self.parse_string(TAG_STRING)?,
                    0x6e => {
                        let start = self.pos;
                        if !self.consume_ascii(b"null") {
                            return Err(());
                        }
                        self.span(TAG_NULL, start, self.pos)?;
                    }
                    0x74 => {
                        let start = self.pos;
                        if !self.consume_ascii(b"true") {
                            return Err(());
                        }
                        self.span(TAG_TRUE, start, self.pos)?;
                    }
                    0x66 => {
                        let start = self.pos;
                        if !self.consume_ascii(b"false") {
                            return Err(());
                        }
                        self.span(TAG_FALSE, start, self.pos)?;
                    }
                    0x2d | 0x30..=0x39 => self.parse_number()?,
                    _ => return Err(()),
                }
                need_value = false;
                continue;
            }

            self.skip_ws();
            let Some(frame) = frames.last().copied() else {
                if self.pos == self.input.len() {
                    return Ok(());
                }
                return Err(());
            };
            match frame {
                Frame::ArrayFirst | Frame::ArrayAfterValue => {
                    if self.pos >= self.input.len() {
                        return Err(());
                    }
                    match self.input[self.pos] {
                        0x2c => {
                            self.pos += 1;
                            let last = frames.len() - 1;
                            frames[last] = Frame::ArrayAfterComma;
                            need_value = true;
                        }
                        0x5d => {
                            self.pos += 1;
                            self.out.push(TAG_END);
                            frames.pop();
                        }
                        _ => return Err(()),
                    }
                }
                Frame::ObjectAfterValue => {
                    if self.pos >= self.input.len() {
                        return Err(());
                    }
                    match self.input[self.pos] {
                        0x2c => {
                            self.pos += 1;
                            let last = frames.len() - 1;
                            frames[last] = Frame::ObjectAfterCommaKey;
                            need_value = true;
                        }
                        0x7d => {
                            self.pos += 1;
                            self.out.push(TAG_END);
                            frames.pop();
                        }
                        _ => return Err(()),
                    }
                }
                Frame::ArrayAfterComma => {
                    let last = frames.len() - 1;
                    frames[last] = Frame::ArrayAfterValue;
                }
                Frame::ObjectValue => {
                    let last = frames.len() - 1;
                    frames[last] = Frame::ObjectAfterValue;
                }
                Frame::ObjectFirstKey | Frame::ObjectAfterCommaKey => {
                    return Err(());
                }
            }
        }
    }
}

fn parse(bytes: &[u8]) -> Result<Vec<u8>, ()> {
    if bytes.len() % 2 != 0 {
        return Err(());
    }
    let mut units = Vec::with_capacity(bytes.len() / 2);
    let mut at = 0;
    while at < bytes.len() {
        units.push(u16::from_le_bytes([bytes[at], bytes[at + 1]]));
        at += 2;
    }
    let mut parser = Parser {
        input: &units,
        pos: 0,
        out: vec![STATUS_OK],
    };
    parser.parse_document()?;
    Ok(parser.out)
}

fn read_input() -> Result<Vec<u8>, io::Errno> {
    let mut input = Vec::new();
    let mut buffer = [0u8; 8192];
    loop {
        let count = io::read(0, &mut buffer)?;
        if count == 0 {
            return Ok(input);
        }
        input.extend_from_slice(&buffer[..count]);
    }
}

fn write_all(mut output: &[u8]) -> Result<(), io::Errno> {
    while !output.is_empty() {
        let count = io::write(1, output)?;
        output = &output[count..];
    }
    Ok(())
}

fn main() -> u8 {
    let Ok(input) = read_input() else {
        return 1;
    };
    let output = match parse(&input) {
        Ok(output) => output,
        Err(()) => vec![STATUS_SYNTAX],
    };
    match write_all(&output) {
        Ok(()) => 0,
        Err(_) => 1,
    }
}
