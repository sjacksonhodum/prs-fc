CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY,
  ts INTEGER NOT NULL,
  day TEXT NOT NULL,
  anon TEXT NOT NULL,
  session TEXT NOT NULL,
  app TEXT,
  type TEXT NOT NULL,
  name TEXT,
  device TEXT,
  country TEXT,
  props TEXT
);
CREATE INDEX IF NOT EXISTS events_type_day ON events (type, day);
CREATE INDEX IF NOT EXISTS events_day ON events (day);
CREATE INDEX IF NOT EXISTS events_device ON events (device);

CREATE TABLE IF NOT EXISTS board_requests (
  id INTEGER PRIMARY KEY,
  ts INTEGER NOT NULL,
  board TEXT NOT NULL,
  mcu TEXT,
  target TEXT,
  link TEXT,
  notes TEXT,
  tester INTEGER,
  app TEXT,
  country TEXT
);
