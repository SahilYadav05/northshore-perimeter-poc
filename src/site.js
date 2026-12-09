// Builds the site model (zones, controllers, cameras, neighbours) from the
// GeoJSON site plan and the camera list served by the gateway.

/**
 * @param {object} geojson  FeatureCollection from GET /v1/site
 * @param {Array}  cameras  list from GET /v1/cameras (optional; falls back to the site plan)
 */
export function buildSite(geojson, cameras) {
  const zones = new Map();
  const controllerRefs = {}; // { A: { '12': 'Z12' }, B: { 'E-04': 'Z22' } }
  const features = { gates: [], buildings: [], coastline: [], treeLines: [], cameras: [] };

  for (const f of geojson.features) {
    const p = f.properties || {};
    switch (p.kind) {
      case 'fence_zone': {
        zones.set(p.zone, {
          id: p.zone,
          side: p.side,
          controller: p.controller,
          controllerRef: String(p.controller_ref),
          camera: p.camera ?? null,
          coordinates: f.geometry.coordinates,
        });
        (controllerRefs[p.controller] ||= {})[String(p.controller_ref)] = p.zone;
        break;
      }
      case 'camera': features.cameras.push({ id: p.id, covers: p.covers, coordinates: f.geometry.coordinates }); break;
      case 'gate': features.gates.push({ name: p.name, coordinates: f.geometry.coordinates }); break;
      case 'building': features.buildings.push({ name: p.name, coordinates: f.geometry.coordinates }); break;
      case 'coastline': features.coastline.push({ name: p.name, coordinates: f.geometry.coordinates }); break;
      case 'tree_line': features.treeLines.push({ coordinates: f.geometry.coordinates }); break;
      default: break;
    }
  }

  // The fence is a closed loop Z01..Z32, so neighbours wrap around.
  const order = [...zones.keys()].sort();
  const neighbours = new Map();
  order.forEach((id, i) => {
    neighbours.set(id, [order[(i - 1 + order.length) % order.length], order[(i + 1) % order.length]]);
  });

  const cameraList = (cameras?.length ? cameras : features.cameras).map((c) => ({ id: c.id, covers: c.covers }));
  const camerasByZone = new Map();
  for (const cam of cameraList) {
    for (const z of cam.covers) (camerasByZone.get(z) || camerasByZone.set(z, []).get(z)).push(cam.id);
  }

  return {
    zones,
    zoneIds: order,
    controllerRefs,
    neighbours,
    cameras: cameraList,
    camerasByZone,
    features,
    geojson,
  };
}

/** Zone id (Z01..Z32) for a controller's own zone reference, or null if unknown. */
export function zoneFor(site, controller, ref) {
  return site.controllerRefs[controller]?.[String(ref)] ?? null;
}
