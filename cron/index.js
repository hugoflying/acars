// Réveil : appelle le site chaque minute pour qu'il cherche les nouveaux messages des avions suivis.
// Cloudflare Pages ne sait pas lancer de tâche programmée, d'où ce petit Worker séparé.
const URL_TICK = 'https://acars-9zn.pages.dev/api/tick';
export default {
  async scheduled() {
    const r = await fetch(URL_TICK);
    console.log(r.status, (await r.text()).slice(0, 200));
  },
  fetch: () => new Response('ok'),
};
