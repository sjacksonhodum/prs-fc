-- ProjectRocketship-3 radio <-> PC bridge (EdgeTX function script)
--
-- Install on the SD card:  /SCRIPTS/FUNCTIONS/rktlnk.lua  +  /SCRIPTS/RKT/bridge.lua
-- On the ROCKET model:     Special Functions -> SFx: switch "ON", action "Lua Script", value "rktlnk"
-- Radio:                   SYS -> Hardware -> USB-VCP = LUA; plug USB in, choose "USB Serial (VCP)"
--
-- Runs whenever the model is loaded, whatever screen is showing:
--   rocket -> PC : CRSF frames EdgeTX hands to Lua are written to USB
--   PC -> rocket : rocket commands read from USB are pushed to the ELRS module
-- Close the ExpressLRS Lua script while flying: it reads from the same queue.
local B = nil

local function init()
  B = loadScript("/SCRIPTS/RKT/bridge.lua")()
  B.init()
end

-- run() is called while the special function is active, background() when it
-- isn't; pump in both so the link never silently stops.
local function run(event) B.pump() end
local function background() B.pump() end

return { init = init, run = run, background = background }
