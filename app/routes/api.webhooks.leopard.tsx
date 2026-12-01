export function action() {
  return Response.json(
    { error: "The legacy Leopards webhook was retired. Use authenticated shipment updates." },
    { status: 410 },
  );
}
