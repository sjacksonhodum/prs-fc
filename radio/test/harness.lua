-- Runs rocket.lua under desktop Lua with fake EdgeTX APIs.
-- stdin protocol (one per line):  DOWN <hex payload incl. type byte>  |  UP <hex bytes from PC>
-- prints:  PC <hex>   (bytes written to USB)   and   PUSH <cmd> <hex data>
bit32 = bit32 or {
  band = function(a, b) return a & b end, bxor = function(a, b) return a ~ b end,
  lshift = function(a, n) return (a << n) & 0xFFFFFFFF end,
}
local downQ, upBuf, now = {}, "", 0
local upChunks = {}                 -- each UP line is released separately (like separate clicks)
function getTime() return now end
function serialWrite(s) io.write("PC ", (s:gsub(".", function(c) return string.format("%02x", c:byte()) end)), "\n") end
function serialRead(n) local k = math.random(0, n); local s = upBuf:sub(1, k); upBuf = upBuf:sub(k + 1); return s end
function crossfireTelemetryPop()
  local f = table.remove(downQ, 1); if not f then return nil end
  local d = {}; for i = 2, #f do d[#d + 1] = f[i] end; return f[1], d
end
function crossfireTelemetryPush(cmd, data)
  local h = {}; for i = 1, #data do h[#h + 1] = string.format("%02x", data[i]) end
  io.write("PUSH ", cmd, " ", table.concat(h), "\n"); return true
end
lcd = { clear = function() end, drawText = function() end }
-- fake telemetry sensors (set SENSORS=none in the environment to test missing sensors)
local SENS = {
  FM = "PAD", Alt = 12.3, VSpd = -0.4, ["Alt+"] = 1534.2, RxBt = 16.4, Sats = 14,
  GPS = { lat = 37.5551234, lon = -122.1234567 }, RQly = 100, ["1RSS"] = -45, TQly = 98, TRSS = -61,
}
if os.getenv("SENSORS") == "none" then SENS = {} end
function getValue(n) return SENS[n] end
DBLSIZE, MIDSIZE, SMLSIZE, WHITE = 0, 0, 0, 0
local ROOT = arg[2]                              -- SD-card root (radio/ folder)
function loadScript(p) return assert(loadfile(ROOT .. p)) end
math.randomseed(3)
local script = dofile(arg[1])
-- count VM instructions per EdgeTX call, like EdgeTX's CPU-limit watchdog
local count, worst, worstName = 0, 0, ""
local function measure(name, f, ...)
  if f == nil then return nil end
  count = 0
  debug.sethook(function() count = count + 1 end, "", 1)
  local r = f(...)
  debug.sethook()
  if count > worst then worst, worstName = count, name end
  return r
end
local w = nil
if script.create then w = measure("create", script.create, { x = 0, y = 0, w = 480, h = 272 }, {}) elseif script.init then measure("init", script.init) end
for l in io.lines() do
  local kind, hex = l:match("^(%u+) (%x+)$")
  local bytes = {}
  for b in hex:gmatch("%x%x") do bytes[#bytes + 1] = tonumber(b, 16) end
  if kind == "DOWN" then downQ[#downQ + 1] = bytes
  else upChunks[#upChunks + 1] = (hex:gsub("%x%x", function(b) return string.char(tonumber(b, 16)) end)) end
end
for i = 1, 400 do
  now = now + 2                       -- 20 ms per call
  if i % 40 == 1 and #upChunks > 0 then upBuf = upBuf .. table.remove(upChunks, 1) end
  measure("background", script.background, w)
end
if script.refresh then measure("refresh", script.refresh, w, 0, nil) else measure("run", script.run, 0) end
if script.run and not script.refresh then for _ = 1, 50 do measure("run", script.run, 0) end end
io.write("WORST ", worst, " ", worstName, "\n")
