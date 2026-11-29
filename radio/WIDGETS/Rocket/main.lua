-- ProjectRocketship-3 status widget (DISPLAY ONLY) for colour EdgeTX radios.
-- Shows the rocket's telemetry sensors and link quality.
--   First: Model -> Telemetry -> "Discover new sensors" with the rocket powered.
-- The PC bridge is the function script /SCRIPTS/FUNCTIONS/rktlnk.lua, run by a
-- Special Function (trigger ON, Lua Script, rktlnk). It must be the only thing
-- reading the rocket's frames, so this widget never touches them.
-- (EdgeTX 2.10 only runs widgets while their screen is drawn - that's why the
-- bridge is NOT a widget: it would stop whenever the screen sleeps.)

local function create(zone, options) return { zone = zone, options = options } end
local function update(w, options) w.options = options end
local function background(w) end

local function num(name, fmt)
  local v = getValue(name)
  if type(v) ~= "number" then return "--" end
  return string.format(fmt, v)
end

local function txt(x, y, s, flags) lcd.drawText(x, y, s, (flags or 0) + (COLOR_THEME_PRIMARY1 or WHITE or 0)) end

local function refresh(w, event, touch)
  local z = w.zone
  local x, y = z.x + 6, z.y + 4
  local big = z.h >= 200
  local F1, F2 = big and DBLSIZE or MIDSIZE, big and MIDSIZE or 0
  local dy = big and 26 or 18
  local fm = getValue("FM")
  if type(fm) ~= "string" or fm == "" then fm = "NO TELEMETRY" end
  txt(x, y, "ROCKET  " .. fm, F1); y = y + (big and 42 or 24)
  txt(x, y, "ALT " .. num("Alt", "%7.1f m") .. "   MAX " .. num("Alt+", "%7.1f m"), F2); y = y + dy
  local gps = getValue("GPS")
  if type(gps) == "table" and gps.lat then
    txt(x, y, string.format("LAT %.7f", gps.lat), F2); y = y + dy
    txt(x, y, string.format("LON %.7f", gps.lon), F2); y = y + dy
  else
    txt(x, y, "GPS -- (no fix)", F2); y = y + dy * 2
  end
  txt(x, y, "SATS " .. num("Sats", "%d") .. "   BATT " .. num("RxBt", "%5.2f V"), F2); y = y + dy
  txt(x, y, "UP   LQ " .. num("RQly", "%3d%%") .. "  " .. num("1RSS", "%4d dBm") ..
            "     DOWN LQ " .. num("TQly", "%3d%%") .. "  " .. num("TRSS", "%4d dBm"), 0)
end

return { name = "Rocket", options = {}, create = create, update = update, refresh = refresh, background = background }
