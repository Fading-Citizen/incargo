import { referenceCities } from "./colombia-reference";
import type { Delivery, Trip } from "../model";
import { referenceCityKey } from "./route-city-key.mjs";

export const normalizeRouteSearch = (value: string) =>
  value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim()
    .replace(/\s+/g, " ");

const cities = new Map<string, (typeof referenceCities)[number][]>();
for (const city of referenceCities) {
  const name = referenceCityKey(city.name);
  cities.set(name, [...(cities.get(name) || []), city]);
}

export function referenceCity(value?: string) {
  const matches = cities.get(referenceCityKey(value));
  return matches?.length === 1 ? matches[0] : undefined;
}

export function routeReference(delivery: Delivery, trip?: Trip) {
  // Only a two-point label can fill a missing endpoint. An explicitly provided
  // unrecognizable endpoint stays unknown, and no address is sent to a provider.
  const route = trip?.route_label.trim().split(/\s*(?:→|->|⇒|[–—-]|\s+(?:a|hasta)\s+)\s*/);
  return {
    origin: referenceCity(
      delivery.origin_text?.trim() || (route?.length === 2 ? route[0] : ""),
    ),
    destination: referenceCity(
      delivery.destination_text?.trim() || (route?.length === 2 ? route[1] : ""),
    ),
  };
}
