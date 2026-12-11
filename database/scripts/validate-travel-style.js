async function requireActiveTravelStyle(client, code, apply) {
  const result = await client.query(
    `SELECT code FROM public.travel_styles WHERE code=$1 AND is_active=TRUE${apply ? ' FOR SHARE' : ''}`,
    [code],
  );
  if (!result.rows[0]) throw new Error(`Travel style ${code} does not exist or is inactive; import stopped.`);
}

module.exports = { requireActiveTravelStyle };
