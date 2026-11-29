import test from "node:test";
import assert from "node:assert/strict";
import { referenceCity, routeReference } from "../src/lib/route-reference";
test("local city reference matches full city names only and never geocodes private addresses", () => {
  assert.equal(referenceCity("Bogotá D.C.")?.name, "Bogota");
  assert.equal(referenceCity("Medellín, Colombia")?.name, "Medellín");
  assert.equal(referenceCity("Calle 5 Bogotá"), undefined);
  assert.equal(referenceCity("No registrada"), undefined);
  assert.equal(referenceCity("Medell\u00edn D.C."), undefined);
  const d = { id: "d", trip_id: "t", customer_name: "test", status: "pending" };
  const trip = {
    id: "t",
    route_label: "Bogotá → Medellín",
    vehicle_plate: "TEST",
    scheduled_date: "2026-10-30",
  };
  assert.equal(routeReference(d, trip).destination?.name, "Medellín");
  assert.equal(
    routeReference(
      { ...d, destination_text: "Dirección privada desconocida" },
      trip,
    ).destination,
    undefined,
  );
});

test("known city aliases and plain two-point formats work, even with legacy whitespace", () => {
  const trip = { id: "t", route_label: "Santiago de Cali — Cartagena de Indias", vehicle_plate: "TEST", scheduled_date: "2026-11-24" };
  const d = { id: "d", trip_id: "t", customer_name: "test", status: "pending", origin_text: "   ", destination_text: "" };
  for (const separator of ["—", "–", "→", "⇒", "->", "-", "a", "hasta"]) {
    const route = routeReference(d, { ...trip, route_label: "Santiago de Cali " + separator + " Cartagena de Indias" });
    assert.equal(route.origin?.name, "Cali");
    assert.equal(route.destination?.name, "Cartagena");
  }
  assert.equal(referenceCity("  Santiago   de Cali , Colombia ")?.name, "Cali");
  assert.equal(referenceCity("Cartagena de Indias, Colombia")?.name, "Cartagena");
  assert.equal(referenceCity("Av. 4, Cartagena de Indias, Colombia"), undefined);
  assert.equal(routeReference(d, { ...trip, route_label: "Cali — Medellín — Cartagena" }).origin, undefined);
  assert.equal(routeReference({ ...d, destination_text: "Edificio privado, Bogotá" }, trip).destination, undefined);
});
