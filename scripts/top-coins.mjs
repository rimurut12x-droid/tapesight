// Lists the most traded Hyperliquid perps (read-only public API).
const r = await fetch('https://api.hyperliquid.xyz/info', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ type: 'metaAndAssetCtxs' }),
});
const [meta, ctx] = await r.json();
const rows = meta.universe
  .map((u, i) => ({ name: u.name, delisted: u.isDelisted, vol: Number(ctx[i].dayNtlVlm) }))
  .filter((x) => x.delisted !== true)
  .sort((a, b) => b.vol - a.vol);
console.log(rows.length, 'listed');
console.log(rows.slice(0, 20).map((x) => `${x.name} $${(x.vol / 1e6).toFixed(0)}M`).join(', '));
