-- ProjectRocketship-3 bridge core (loaded by /SCRIPTS/FUNCTIONS/rktlnk.lua)
--   rocket -> PC : CRSF frames EdgeTX hands to Lua are re-framed and written to USB
--   PC -> rocket : CRSF MSP frames read from USB are pushed to the ELRS module
-- Lua 5.2 (EdgeTX). Written to stay well under EdgeTX's per-call CPU limit:
-- pre-computed CRC table, whole-frame string conversion, bounded work per call.

local CRC = { [0] = 0x00,
  0xD5,0x7F,0xAA,0xFE,0x2B,0x81,0x54,0x29,0xFC,0x56,0x83,0xD7,0x02,0xA8,0x7D,
  0x52,0x87,0x2D,0xF8,0xAC,0x79,0xD3,0x06,0x7B,0xAE,0x04,0xD1,0x85,0x50,0xFA,0x2F,
  0xA4,0x71,0xDB,0x0E,0x5A,0x8F,0x25,0xF0,0x8D,0x58,0xF2,0x27,0x73,0xA6,0x0C,0xD9,
  0xF6,0x23,0x89,0x5C,0x08,0xDD,0x77,0xA2,0xDF,0x0A,0xA0,0x75,0x21,0xF4,0x5E,0x8B,
  0x9D,0x48,0xE2,0x37,0x63,0xB6,0x1C,0xC9,0xB4,0x61,0xCB,0x1E,0x4A,0x9F,0x35,0xE0,
  0xCF,0x1A,0xB0,0x65,0x31,0xE4,0x4E,0x9B,0xE6,0x33,0x99,0x4C,0x18,0xCD,0x67,0xB2,
  0x39,0xEC,0x46,0x93,0xC7,0x12,0xB8,0x6D,0x10,0xC5,0x6F,0xBA,0xEE,0x3B,0x91,0x44,
  0x6B,0xBE,0x14,0xC1,0x95,0x40,0xEA,0x3F,0x42,0x97,0x3D,0xE8,0xBC,0x69,0xC3,0x16,
  0xEF,0x3A,0x90,0x45,0x11,0xC4,0x6E,0xBB,0xC6,0x13,0xB9,0x6C,0x38,0xED,0x47,0x92,
  0xBD,0x68,0xC2,0x17,0x43,0x96,0x3C,0xE9,0x94,0x41,0xEB,0x3E,0x6A,0xBF,0x15,0xC0,
  0x4B,0x9E,0x34,0xE1,0xB5,0x60,0xCA,0x1F,0x62,0xB7,0x1D,0xC8,0x9C,0x49,0xE3,0x36,
  0x19,0xCC,0x66,0xB3,0xE7,0x32,0x98,0x4D,0x30,0xE5,0x4F,0x9A,0xCE,0x1B,0xB1,0x64,
  0x72,0xA7,0x0D,0xD8,0x8C,0x59,0xF3,0x26,0x5B,0x8E,0x24,0xF1,0xA5,0x70,0xDA,0x0F,
  0x20,0xF5,0x5F,0x8A,0xDE,0x0B,0xA1,0x74,0x09,0xDC,0x76,0xA3,0xF7,0x22,0x88,0x5D,
  0xD6,0x03,0xA9,0x7C,0x28,0xFD,0x57,0x82,0xFF,0x2A,0x80,0x55,0x01,0xD4,0x7E,0xAB,
  0x84,0x51,0xFB,0x2E,0x7A,0xAF,0x05,0xD0,0xAD,0x78,0xD2,0x07,0x53,0x86,0x2C,0xF9,
}

local bxor = bit32.bxor
local schar, sbyte = string.char, string.byte
local unpack = table.unpack or unpack

local MAX_DOWN_PER_CALL = 6     -- frames forwarded to the PC per call
local MAX_UP_BYTES = 48         -- bytes read from the PC per call

local rx, rxPos = {}, 1         -- bytes from the PC; rxPos = first unparsed byte
local pending = nil             -- uplink frame waiting for buffer space {cmd, data}
-- Uplink guard: every command relayed by ELRS costs downlink slots for its
-- acknowledgement, so cap the rate and drop exact repeats.
local UP_MIN_GAP = 20           -- ticks (10 ms each): at most 5 commands per second
local lastUpTime, lastUpSig = -1000, ""
local upDropped = 0
local st = {
  state = -1, alt = 0, vel = 0, maxAlt = 0, vbat = 0, sats = 0, fix = 0,
  lat = 0, lon = 0, flags = 0, lastFast = 0, event = "", eventT = 0,
  toPc = 0, fromPc = 0,
}
local STATES = { [0] = "BOOT", "CALIB", "PAD", "BOOST", "COAST", "DESCENT", "LANDED" }

local function u16(d, i) return (d[i] or 0) + (d[i + 1] or 0) * 256 end
local function u32(d, i) return u16(d, i) + u16(d, i + 2) * 65536 end
local function i32(d, i) local v = u32(d, i); if v >= 2147483648 then v = v - 4294967296 end; return v end
local function i16(d, i) local v = u16(d, i); if v >= 32768 then v = v - 65536 end; return v end

local function noteFrame(cmd, d)
  if cmd ~= 0x80 then return end
  local sub, n = d[1], #d
  if sub == 0x46 and n >= 35 then             -- 'F' fast
    st.state = d[7]; st.flags = u16(d, 8)
    st.alt = i32(d, 10) / 100; st.vel = i16(d, 14) / 10
    st.vbat = u16(d, 34) / 1000
    st.lastFast = getTime()
  elseif sub == 0x53 and n >= 29 then         -- 'S' status
    st.lat = i32(d, 7) / 1e7; st.lon = i32(d, 11) / 1e7
    st.sats = d[23]; st.fix = d[24]; st.maxAlt = i32(d, 26) / 100
  elseif sub == 0x45 and n >= 13 then         -- 'E' event
    local txt = schar(unpack(d, 13, n))
    if txt ~= st.event then st.event = txt; st.eventT = getTime() end
  end
end

local function toPc(cmd, d)
  local n = #d
  local c = CRC[cmd]
  for i = 1, n do c = CRC[bxor(c, d[i])] end
  if n > 0 then
    serialWrite(schar(0xC8, n + 2, cmd) .. schar(unpack(d, 1, n)) .. schar(c))
  else
    serialWrite(schar(0xC8, 2, cmd, c))
  end
  st.toPc = st.toPc + 1
end

local function pumpDown()
  for _ = 1, MAX_DOWN_PER_CALL do
    local cmd, data = crossfireTelemetryPop()
    if cmd == nil then return end
    toPc(cmd, data)
    noteFrame(cmd, data)
  end
end

local function compact()
  if rxPos > 1 then
    local r, k = {}, 0
    for i = rxPos, #rx do k = k + 1; r[k] = rx[i] end
    rx, rxPos = r, 1
  end
end

local function pumpUp()
  if pending then
    if crossfireTelemetryPush(pending[1], pending[2]) then pending = nil else return end
  end
  local s = serialRead(MAX_UP_BYTES)
  if s and #s > 0 then
    local n = #rx
    local b = { sbyte(s, 1, #s) }
    for i = 1, #b do rx[n + i] = b[i] end
  end
  -- parse at most a few frames per call
  for _ = 1, 4 do
    local avail = #rx - rxPos + 1
    if avail < 4 then break end
    local sync = rx[rxPos]
    if sync ~= 0xC8 and sync ~= 0xEA and sync ~= 0xEE then
      rxPos = rxPos + 1
    else
      local len = rx[rxPos + 1]
      if len < 2 or len > 62 then
        rxPos = rxPos + 1
      elseif avail < len + 2 then
        break
      else
        local c = 0
        local last = rxPos + len
        for i = rxPos + 2, last do c = CRC[bxor(c, rx[i])] end
        if c == rx[last + 1] then
          local cmd = rx[rxPos + 2]
          if cmd == 0x7C or cmd == 0x7A then   -- only rocket commands go up
            local data = { unpack(rx, rxPos + 3, last) }
            local sig = schar(cmd) .. schar(unpack(data))
            local now = getTime()
            if (sig == lastUpSig and now - lastUpTime < 50) or now - lastUpTime < UP_MIN_GAP then
              upDropped = upDropped + 1           -- repeat or too fast: drop
            else
              lastUpTime, lastUpSig = now, sig
              st.fromPc = st.fromPc + 1
              if not crossfireTelemetryPush(cmd, data) then pending = { cmd, data } end
            end
          end
          rxPos = last + 2
        else
          rxPos = rxPos + 1                   -- bad CRC: resync
        end
      end
    end
  end
  if rxPos > 64 then compact() end
  if #rx - rxPos > 512 then rx, rxPos = {}, 1 end
end

local M = { st = st, STATES = STATES, upDropped = function() return upDropped end }
function M.init() end
function M.pump() pumpDown(); pumpUp() end
return M
