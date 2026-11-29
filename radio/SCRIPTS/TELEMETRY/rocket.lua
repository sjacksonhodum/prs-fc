-- ProjectRocketship-3 status page for black & white EdgeTX radios (display only).
-- The PC bridge is the function script /SCRIPTS/FUNCTIONS/rktlnk.lua.
local function n(name, fmt) local v = getValue(name); return type(v) == "number" and string.format(fmt, v) or "--" end
local function run(event)
  lcd.clear()
  local fm = getValue("FM"); if type(fm) ~= "string" then fm = "NO TELEM" end
  lcd.drawText(1, 1, "ROCKET " .. fm, 0)
  lcd.drawText(1, 12, "ALT " .. n("Alt", "%.1f") .. " VS " .. n("VSpd", "%+.1f"), 0)
  lcd.drawText(1, 22, "MAX " .. n("Alt+", "%.1f") .. " " .. n("RxBt", "%.2fV"), 0)
  local g = getValue("GPS")
  if type(g) == "table" and g.lat then
    lcd.drawText(1, 32, string.format("%.6f", g.lat), 0)
    lcd.drawText(1, 42, string.format("%.6f", g.lon), 0)
  end
  lcd.drawText(1, 52, "LQ up " .. n("RQly", "%d") .. " dn " .. n("TQly", "%d"), SMLSIZE)
  return 0
end
return { run = run }
