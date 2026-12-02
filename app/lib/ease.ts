// Quadratic ease-in-out on t ∈ [0, 1]. Shared so the vehicle marker's glide and the follow-camera
// pan use the same curve; otherwise the marker slides off-centre and snaps back. See
// VEHICLES.animationMs, useVehicleFollow.
export function easeInOutQuad(t: number) {
  return t < 0.5 ? 2 * t * t : -1 + (4 - 2 * t) * t;
}
