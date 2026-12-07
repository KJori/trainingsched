import test from "node:test";
import assert from "node:assert/strict";
import { weightEntities, weightHistory } from "../server/ha.js";
import { weightSeries, weightTrend } from "../shared/plan.js";

const st = (entity_id, state, unit, extra = {}) => ({ entity_id, state, attributes: { unit_of_measurement: unit, friendly_name: entity_id.split(".")[1], ...extra } });

test("weight sensors: by unit or device class, with a value a person could weigh", () => {
  const list = weightEntities([
    st("sensor.scale_a_weight", "72.4", "kg"),
    st("sensor.scale_b", "165.2", "lb"),
    st("sensor.flour_jar", "850", "g"),               // 0.85 kg: not a person
    st("sensor.truck_load", "4200", "kg"),            // too heavy
    st("sensor.body_mass", "unknown", "", { device_class: "weight" }),
    st("sensor.living_room_temperature", "20.5", "°C"),
    st("input_number.weight_goal", "70", "kg"),       // not a sensor
  ]);
  assert.deepEqual(list.map((e) => e.entity), ["sensor.body_mass", "sensor.scale_a_weight", "sensor.scale_b"]);
});

test("weight history: last reading of each day, converted to kg, junk skipped", async () => {
  const at = (d, h) => new Date(`${d}T${String(h).padStart(2, "0")}:00:00`).toISOString();
  const client = {
    state: async () => ({ state: "160", attributes: { unit_of_measurement: "lb" } }),
    history: async () => [[
      { state: "161.0", last_changed: at("2027-01-04", 7) },
      { state: "160.0", last_changed: at("2027-01-04", 21) },
      { state: "unavailable", last_changed: at("2027-01-05", 7) },
      { state: "159.4", last_changed: at("2027-01-06", 7) },
      { state: "12", last_changed: at("2027-01-07", 7) },
    ]],
  };
  const days = await weightHistory(client, "sensor.scale_b", "2027-01-01");
  assert.deepEqual(days, [{ date: "2027-01-04", kg: 72.6 }, { date: "2027-01-06", kg: 72.3 }]);
});

test("weight series: typed-in wins, then the chosen source; trend is a 7-day average", () => {
  const p = { weight: { source: "ha" } };
  const ws = weightSeries(p, [
    { date: "2027-01-01", kg: 80, source: "garmin" }, { date: "2027-01-01", kg: 79, source: "ha" },
    { date: "2027-01-02", kg: 78, source: "ha" }, { date: "2027-01-02", kg: 77.5, source: "manual" },
  ]);
  assert.deepEqual(ws.map((w) => w.kg), [79, 77.5]);
  const days = Array.from({ length: 40 }, (_, i) => ({ date: new Date(Date.UTC(2027, 0, 1 + i)).toISOString().slice(0, 10), kg: 80 - i * 0.05, source: "ha" }));
  const t = weightTrend(weightSeries(p, days), "2027-02-09");
  assert.equal(t.last.date, "2027-02-09");
  assert.equal(t.change28, -1.4);
});
