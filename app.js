/* ============================================================
   Brew Library — personal coffee brewing recipe library
   Vanilla JS · no build step · Google sign-in, synced per-user via Firestore
   ============================================================ */
(function () {
'use strict';

/* ---------------------------------------------------------
   1. Storage
   --------------------------------------------------------- */

var state = null;

// Bump whenever the built-in starter library below changes. A stored library
// that is still untouched starter data picks the new version up automatically;
// once you edit anything, your data is yours and is never replaced.
var SEED_VERSION = 7;

// The one account that starts with the full 101-recipe starter library.
// Everyone else invited to the app starts blank — your personal coffee list
// shouldn't land in a friend's account just because they signed in.
//
// Stored as a SHA-256 hash rather than the plain address, since this file
// is public (deployed as-is, no build step) — this keeps the email out of
// anyone reading the source while the check itself still works the same.
// Recompute with: crypto.subtle.digest('SHA-256', new TextEncoder().encode(email))
var OWNER_EMAIL_HASH = 'b4b829003004fb5d96cf13da1c211429f519bbcfd703c46b3d8e540c01c9781a';

function sha256Hex(text) {
  if (!(window.crypto && window.crypto.subtle)) return Promise.resolve('');
  return window.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)).then(function (buf) {
    return Array.prototype.map.call(new Uint8Array(buf), function (b) {
      return b.toString(16).padStart(2, '0');
    }).join('');
  });
}

var currentUser = null;      // Firebase user object once signed in, else null
var authPhase = 'loading';   // 'loading' | 'signedOut' | 'ready' | 'error'
var unsubscribeLibrary = null;

function uid(prefix) {
  return (prefix || 'x') + '-' + Math.random().toString(36).slice(2, 9);
}

// Any save that isn't the initial seed marks the library as user-owned.
function save(opts) {
  if (!opts || !opts.keepPristine) state.pristine = false;
  if (currentUser && window.Brew) {
    window.Brew.saveLibrary(currentUser.uid, state).catch(function () {
      toast(t('Could not sync — check your connection.'));
    });
  }
}

// Reuses the built-in grinders/methods/styles (generic, reusable across
// anyone) but starts with no coffees or recipes — those are personal.
// The methods a new account starts with. The rest of seed()'s methods are
// the owner's own kit (particular baskets, a particular drip machine).
var GENERAL_METHODS = { 'me-v60': 1, 'me-origami': 1, 'me-aeropress': 1, 'me-moka': 1, 'me-espresso': 1 };

function emptyLibrary() {
  var base = seed();
  return {
    version: 1, seedVersion: SEED_VERSION, pristine: true,
    coffees: [], recipes: [], roasters: [],
    grinders: base.grinders,
    methods: base.methods.filter(function (me) { return GENERAL_METHODS[me.id]; }),
    styles: base.styles
  };
}

// Returns a Promise<library> — resolving the hash check is async, so this
// is too. Falls back to a blank library for anyone if hashing isn't
// available (window.crypto.subtle needs a secure context: https/localhost).
function initialLibraryFor(user) {
  if (!user || !user.email) return Promise.resolve(emptyLibrary());
  return sha256Hex(user.email.toLowerCase()).then(function (hash) {
    return hash === OWNER_EMAIL_HASH ? seed() : emptyLibrary();
  });
}

/* ---------------------------------------------------------
   2. Seed data — the reusable entities
   --------------------------------------------------------- */

/* Built-in recipe styles, defined outside seed() so an existing library can
   be topped up with newly added ones without regenerating everything else.
   Returns a fresh deep copy each call — these get edited in place once they
   land in a user's library, and a shared reference would leak one account's
   edits into the next seed. */
function builtinStyles() {
  return JSON.parse(JSON.stringify([
    { id: 'st-hoffmann', name: 'James Hoffmann V60', author: 'James Hoffmann',
      notes: 'Ultimate V60 technique — bloom, two pours, swirl, even drawdown.' },
    { id: 'st-hoffmann-aeropress', name: 'James Hoffmann AeroPress', author: 'James Hoffmann',
      notes: 'Ultimate AeroPress technique — all the water at once, a long steep, a swirl, ' +
        'then a gentle press. His published figures are 11 g to 200 g of water just off the boil; ' +
        'the schedule scales to whatever dose and water the recipe carries.' },
    { id: 'st-tetsu-sweet', name: 'Tetsu Kasuya — Sweet', author: 'Tetsu Kasuya',
      notes: '4:6 method. A smaller first pour pushes the cup toward sweetness.' },
    { id: 'st-tetsu-acid', name: 'Tetsu Kasuya — Acid', author: 'Tetsu Kasuya',
      notes: '4:6 method. A larger first pour brings out acidity and brightness.' },
    { id: 'st-tetsu-strength', name: 'Tetsu Kasuya — Strength', author: 'Tetsu Kasuya',
      notes: '4:6 method. Balanced first 40%, then the remaining 60% split into three pours for a stronger cup.' },
    { id: 'st-espresso', name: 'Espresso', author: '',
      notes: 'A pressure shot rather than a pour: dial in with dose, grind and shot time instead of a pour schedule.' },
    // These two styles carry written steps rather than a built-in formula,
    // which is exactly what makes them editable: hasFormula() is false for
    // them, so they open in the step builder like any style you'd write
    // yourself.
    { id: 'st-aeropress-inverted', name: 'AeroPress (Inverted)', author: '',
      notes: 'Brewed upside down, so the coffee steeps in full contact with the water instead of ' +
        'draining early — that buys a longer, more even extraction before you flip and press. ' +
        'A 1:15 ratio is a solid starting point; scale to taste.',
      steps: [
        { t: '0:00', label: 'Flip the AeroPress upside down, seat the plunger a few rings in, then add the coffee.' },
        { t: '0:15', label: 'Pour in all the water and stir well to saturate every ground.' },
        { t: '1:00', label: 'Wet the filter, screw on the cap, then let it steep undisturbed.' },
        { t: '1:30', label: 'Flip upright onto your mug.' },
        { t: '1:45', label: 'Press slowly and evenly — about 30 seconds.' }
      ] },
    // Figures are his published Ultimate Pour Over at a 20 g dose — the pours
    // are cumulative totals, not per-pour amounts.
    { id: 'st-hedrick-v60', name: 'Lance Hedrick V60', author: 'Lance Hedrick',
      notes: 'Catch-all pour over that suits any dripper and any roast. Level the bed before blooming, ' +
        'and pour slowly — aggressive pours over-agitate the grounds and push the cup bitter. ' +
        'Water 100°C for light roasts, 92°C medium, 85°C dark.',
      steps: [
        { t: '0:00', label: 'Bloom to 60 g — three times the dose. Swirl gently to wet every ground.' },
        { t: '0:30', label: 'Pour to 100 g total in a slow, steady circle.' },
        { t: '1:00', label: 'Pour to 200 g total.' },
        { t: '1:30', label: 'Pour to 300 g total, or your target weight.' },
        { t: '2:00', label: 'Let it draw down — aim to finish around 3:00.' }
      ] }
  ]));
}

/* Bump when a new built-in style is added. Tracked per library so the
   backfill runs exactly once: a style the user then deletes stays deleted
   rather than reappearing on every load. */
var BUILTIN_STYLES_VERSION = 4;

function seed() {
  var coffees = [
    { id: "cof-patrick", name: "Patrick", roaster: "", origin: '', process: '', roast: '', varietal: '', notes: '' },
    { id: "cof-bridge", name: "Bridge Coffee", roaster: "", origin: '', process: '', roast: '', varietal: '', notes: '' },
    { id: "cof-campos-altos", name: "Café Campos Altos", roaster: "", origin: '', process: '', roast: '', varietal: '', notes: '' },
    { id: "cof-cafeco", name: "Cafe&Co", roaster: "", origin: '', process: '', roast: '', varietal: '', notes: '' },
    { id: "cof-encantos-sensacao", name: "Sensação", roaster: "Encantos", origin: '', process: '', roast: '', varietal: '', notes: '' },
    { id: "cof-encantos-agrado", name: "Agrado", roaster: "Encantos", origin: '', process: '', roast: '', varietal: '', notes: '' },
    { id: "cof-moka-bela-epoca", name: "Bela Época Orgânico", roaster: "Moka Clube", origin: '', process: '', roast: '', varietal: '', notes: '' },
    { id: "cof-moka-familia-protazio", name: "Família Protazio", roaster: "Moka Clube", origin: '', process: '', roast: '', varietal: '', notes: '' },
    { id: "cof-moka-tropical", name: "Tropical", roaster: "Moka Clube", origin: '', process: '', roast: '', varietal: '', notes: '' },
    { id: "cof-moka-irmaos-moscardini", name: "Irmãos Moscardini", roaster: "Moka Clube", origin: '', process: '', roast: '', varietal: '', notes: '' },
    { id: "cof-brazuca-laranja", name: "Laranja", roaster: "Brazucafé", origin: '', process: '', roast: '', varietal: '', notes: '' },
    { id: "cof-moka-grand-hotel", name: "Grand Hotel", roaster: "Moka Clube", origin: '', process: '', roast: '', varietal: '', notes: '' },
    { id: "cof-brazuca-chocolate-belga", name: "Chocolate Belga", roaster: "Brazucafé", origin: '', process: '', roast: '', varietal: '', notes: '' },
    { id: "cof-moka-santa-luzia", name: "Sítio Santa Luzia", roaster: "Moka Clube", origin: '', process: '', roast: '', varietal: '', notes: '' },
    { id: "cof-moka-flor-de-cacau", name: "Flor de Cacau", roaster: "Moka Clube", origin: '', process: '', roast: '', varietal: '', notes: '' },
    { id: "cof-moka-salada-de-frutas", name: "Salada de Frutas", roaster: "Moka Clube", origin: '', process: '', roast: '', varietal: '', notes: '' },
    { id: "cof-moka-serra-da-canastra", name: "Serra da Canastra", roaster: "Moka Clube", origin: '', process: '', roast: '', varietal: '', notes: '' },
    { id: "cof-cafe-das-pedras", name: "Café das Pedras", roaster: "", origin: '', process: '', roast: '', varietal: '', notes: '' },
    { id: "cof-moka-coopiata-bahia", name: "Coopiatã Bahia", roaster: "Moka Clube", origin: '', process: '', roast: '', varietal: '', notes: '' },
    { id: "cof-moka-boa-vista-pinhal", name: "Fazenda Boa Vista de Pinhal", roaster: "Moka Clube", origin: '', process: '', roast: '', varietal: '', notes: '' },
    { id: "cof-moka-olhos-dagua", name: "Fazenda Olhos D'Água", roaster: "Moka Clube", origin: '', process: '', roast: '', varietal: '', notes: '' },
    { id: "cof-moka-bala-de-caramelo", name: "Bala de Caramelo", roaster: "Moka Clube", origin: '', process: '', roast: '', varietal: '', notes: '' },
    { id: "cof-moka-maca-do-amor", name: "Maçã do Amor", roaster: "Moka Clube", origin: '', process: '', roast: '', varietal: '', notes: '' },
    { id: "cof-moka-caldo-de-cana", name: "Caldo de Cana e Limão", roaster: "Moka Clube", origin: '', process: '', roast: '', varietal: '', notes: '' },
    { id: "cof-moka-chocolate-trufado", name: "Chocolate Trufado", roaster: "Moka Clube", origin: '', process: '', roast: '', varietal: '', notes: '' },
    { id: "cof-ror-mokinha", name: "Mokinha", roaster: "Ror", origin: '', process: '', roast: '', varietal: '', notes: '' },
    { id: "cof-moka-bioma-moca", name: "Bioma Moça", roaster: "Moka Clube", origin: '', process: '', roast: '', varietal: '', notes: '' },
    { id: "cof-moka-fazenda-tombado", name: "Fazenda Tombado", roaster: "Moka Clube", origin: '', process: '', roast: '', varietal: '', notes: '' },
    { id: "cof-moka-fazenda-cachoeira", name: "Fazenda Cachoeira", roaster: "Moka Clube", origin: '', process: '', roast: '', varietal: '', notes: '' },
    { id: "cof-williams-rodrigo-mazzocco", name: "Rodrigo Mazzocco", roaster: "Williams & Sons", origin: '', process: '', roast: '', varietal: '', notes: '' },
    { id: "cof-moka-castanha-capixaba", name: "Castanha Capixaba", roaster: "Moka Clube", origin: '', process: '', roast: '', varietal: '', notes: '' },
    { id: "cof-moka-geisha-terracota", name: "Geisha Terracota", roaster: "Moka Clube", origin: '', process: '', roast: '', varietal: '', notes: '' },
    { id: "cof-moka-fazenda-engenho", name: "Fazenda Engenho", roaster: "Moka Clube", origin: '', process: '', roast: '', varietal: '', notes: '' },
    { id: "cof-lucca-fazenda-california", name: "Fazenda California", roaster: "Lucca", origin: '', process: '', roast: '', varietal: '', notes: '' },
    { id: "cof-lucca-pessego", name: "Pêssego", roaster: "Lucca", origin: '', process: '', roast: '', varietal: '', notes: '' },
    { id: "cof-intelligenza-acorda-pra-vida", name: "Acorda pra Vida — Lote 86", roaster: "Intelligenza", origin: '', process: '', roast: '', varietal: '', notes: '' },
    { id: "cof-coffeepp-solos-vulcanicos", name: "Solos Vulcânicos", roaster: "Coffee ++", origin: '', process: '', roast: '', varietal: '', notes: '' },
    { id: "cof-noname-fazenda-sertao", name: "Fazenda Sertão", roaster: "No Name", origin: '', process: '', roast: '', varietal: '', notes: '' },
    { id: "cof-lucca-sitio-vinhedo", name: "Sítio Vinhedo", roaster: "Lucca", origin: '', process: '', roast: '', varietal: '', notes: '' },
    { id: "cof-sabino-gabriel-lamounier", name: "Gabriel Lamounier", roaster: "Sabino", origin: '', process: '', roast: '', varietal: '', notes: '' },
    { id: "cof-lucca-caffe-nato", name: "Caffè Nato", roaster: "Lucca", origin: '', process: '', roast: '', varietal: '', notes: '' },
    { id: "cof-lucca-rio-brilhante", name: "Rio Brilhante", roaster: "Lucca", origin: '', process: '', roast: '', varietal: '', notes: '' },
    { id: "cof-lucca-california-perola-negra", name: "Fazenda California — Pérola Negra", roaster: "Lucca", origin: '', process: '', roast: '', varietal: '', notes: '' },
    { id: "cof-lucca-labareda", name: "Labareda", roaster: "Lucca", origin: '', process: '', roast: '', varietal: '', notes: '' },
    { id: "cof-moka-fazenda-capadocia", name: "Fazenda Capadócia", roaster: "Moka Clube", origin: '', process: '', roast: '', varietal: '', notes: '' },
    { id: "cof-moka-sitio-palmito", name: "Sítio Palmito", roaster: "Moka Clube", origin: '', process: '', roast: '', varietal: '', notes: '' },
    { id: "cof-five-nosso-talhao", name: "Nosso Talhão", roaster: "Five Roasters", origin: '', process: '', roast: '', varietal: '', notes: '' },
    { id: "cof-lucca-honey-coffee-moka", name: "Honey & Coffee Moka", roaster: "Lucca", origin: '', process: '', roast: '', varietal: '', notes: '' },
    { id: "cof-lucca-fazenda-samambaia", name: "Fazenda Samambaia", roaster: "Lucca", origin: '', process: '', roast: '', varietal: '', notes: '' },
    { id: "cof-five-vista-do-brigadeiro", name: "Vista do Brigadeiro", roaster: "Five Roasters", origin: '', process: '', roast: '', varietal: '', notes: '' },
    { id: "cof-lucca-forquilha-florada-setembro", name: "Forquilha do Rio — Florada de Setembro", roaster: "Lucca", origin: '', process: '', roast: '', varietal: '', notes: '' },
    { id: "cof-lucca-fazenda-cariama", name: "Fazenda Cariama", roaster: "Lucca", origin: '', process: '', roast: '', varietal: '', notes: '' },
    { id: "cof-arbor-10-anos", name: "10 Anos", roaster: "Arbor", origin: '', process: '', roast: '', varietal: '', notes: '' },
    { id: "cof-leve-cafeina", name: "Leve Cafeína", roaster: "", origin: '', process: '', roast: '', varietal: '', notes: '' },
    { id: "cof-sabino-nivaldo-rocha", name: "Nivaldo Rocha", roaster: "Sabino", origin: '', process: '', roast: '', varietal: '', notes: '' },
    { id: "cof-arbor-laranjinha", name: "Laranjinha", roaster: "Arbor", origin: '', process: '', roast: '', varietal: '', notes: '' },
    { id: "cof-sabino-thais-paiva", name: "Thaís Paiva", roaster: "Sabino", origin: '', process: '', roast: '', varietal: '', notes: '' },
    { id: "cof-williams-gabriel-lamounier", name: "Gabriel Lamounier", roaster: "Williams & Sons", origin: '', process: '', roast: '', varietal: '', notes: '' },
  ];

  var grinders = [
    { id: 'gr-kingrinder', name: 'KINGrinder', kind: 'Hand grinder', unit: 'clicks', notes: '' },
    { id: 'gr-starseeker', name: 'Starseeker', kind: 'Hand grinder', unit: 'clicks', notes: '' },
    { id: 'gr-timemore-c2', name: 'Timemore C2', kind: 'Hand grinder', unit: 'clicks', notes: '' },
    { id: 'gr-oster', name: 'Oster', kind: 'Electric grinder', unit: 'dial', notes: '' }
  ];

  var methods = [
    { id: 'me-v60', name: 'V60', kind: 'Pour over', ratio: '1:16', notes: '' },
    { id: 'me-origami', name: 'Origami', kind: 'Pour over', ratio: '1:16', notes: '' },
    { id: 'me-aeropress', name: 'AeroPress', kind: 'Immersion', ratio: '1:16', notes: '' },
    { id: 'me-b75', name: 'Timemore B75', kind: 'Pour over', ratio: '1:15', notes: '' },
    { id: 'me-moka', name: 'Moka Pot', kind: 'Stovetop', ratio: '1:10', notes: '' },
    { id: 'me-espresso', name: 'Espresso', kind: 'Pressure', ratio: '1:2', notes: '' },
    { id: 'me-esp-dex', name: 'Espresso — DEX basket', kind: 'Pressure', ratio: '', notes: 'Cesto DEX.' },
    { id: 'me-esp-3bomber', name: 'Espresso — 3Bomber (18g basket)', kind: 'Pressure', ratio: '', notes: 'Cesto 3Bomber 18g.' },
    { id: 'me-filtro-oster', name: 'Filtro Oster', kind: 'Drip filter', ratio: '', notes: '' }
  ];

  var styles = builtinStyles();

  var now = Date.now();
  var recipes = [];
  function addRecipe(o) {
    // Water follows the recipe style: 250g for James Hoffmann, 300g for Tetsu Kasuya.
    var water = o.s === 'st-hoffmann' ? 250 : (o.s === 'st-tetsu-sweet' ? 300 : '');
    recipes.push({
      id: uid('rec'), name: '', coffeeId: o.c, grinderId: o.g, grindSize: o.gr,
      methodId: o.m, styleId: o.s, dose: o.dose, water: water, temp: o.temp, brewTime: o.time,
      steps: [], notes: o.notes || '', rating: 0, fav: false,
      createdAt: now - recipes.length, updatedAt: now - recipes.length
    });
  }

  addRecipe({ c: "cof-patrick", m: "me-esp-dex", g: "gr-oster", gr: "Dial 11", s: "st-espresso", dose: 20, temp: '', time: "", notes: "" });
  addRecipe({ c: "cof-patrick", m: "me-esp-dex", g: "gr-kingrinder", gr: "1 turn + 8 clicks", s: "st-espresso", dose: 20, temp: '', time: "~0:28", notes: "" });
  addRecipe({ c: "cof-patrick", m: "me-esp-3bomber", g: "gr-kingrinder", gr: "1 turn", s: "st-espresso", dose: 18, temp: '', time: "~0:28", notes: "" });
  addRecipe({ c: "cof-patrick", m: "me-origami", g: "gr-kingrinder", gr: "1 turn + 55 clicks", s: "st-hoffmann", dose: 15, temp: 94, time: "3:15", notes: "" });
  addRecipe({ c: "cof-bridge", m: "me-esp-dex", g: "gr-oster", gr: "Dial 10", s: "st-espresso", dose: 20, temp: '', time: "", notes: "" });
  addRecipe({ c: "cof-bridge", m: "me-esp-dex", g: "gr-kingrinder", gr: "1 turn + 3 clicks", s: "st-espresso", dose: 20, temp: '', time: "~0:28", notes: "" });
  addRecipe({ c: "cof-campos-altos", m: "me-esp-dex", g: "gr-kingrinder", gr: "1 turn + 10 clicks", s: "st-espresso", dose: 20, temp: '', time: "~0:28", notes: "" });
  addRecipe({ c: "cof-cafeco", m: "me-esp-dex", g: "gr-kingrinder", gr: "1 turn + 8 clicks", s: "st-espresso", dose: 20, temp: '', time: "~0:30", notes: "" });
  addRecipe({ c: "cof-encantos-sensacao", m: "me-esp-dex", g: "gr-kingrinder", gr: "1 turn + 5 clicks (ou 1 turn + 4)", s: "st-espresso", dose: 22, temp: '', time: "~0:28", notes: "" });
  addRecipe({ c: "cof-encantos-agrado", m: "me-esp-dex", g: "gr-kingrinder", gr: "1 turn + 5 clicks", s: "st-espresso", dose: 22, temp: '', time: "~0:28", notes: "" });
  addRecipe({ c: "cof-moka-bela-epoca", m: "me-esp-dex", g: "gr-kingrinder", gr: "1 turn + 6 clicks", s: "st-espresso", dose: 22, temp: '', time: "~0:26", notes: "" });
  addRecipe({ c: "cof-moka-bela-epoca", m: "me-origami", g: "gr-kingrinder", gr: "2 turns + 25 clicks", s: "st-hoffmann", dose: '', temp: '', time: "", notes: "" });
  addRecipe({ c: "cof-moka-bela-epoca", m: "me-aeropress", g: "gr-timemore-c2", gr: "21 clicks", s: "st-hoffmann-aeropress", dose: '', temp: '', time: "", notes: "" });
  addRecipe({ c: "cof-moka-familia-protazio", m: "me-esp-3bomber", g: "gr-kingrinder", gr: "1 turn + 4 clicks", s: "st-espresso", dose: 18, temp: '', time: "", notes: "" });
  addRecipe({ c: "cof-moka-familia-protazio", m: "me-v60", g: "gr-kingrinder", gr: "3 turns + 39 clicks", s: "st-hoffmann", dose: 15, temp: '', time: "", notes: "" });
  addRecipe({ c: "cof-moka-familia-protazio", m: "me-origami", g: "gr-kingrinder", gr: "1 turn + 49 clicks", s: "st-hoffmann", dose: 15, temp: '', time: "", notes: "" });
  addRecipe({ c: "cof-moka-familia-protazio", m: "me-aeropress", g: "gr-kingrinder", gr: "1 turn + 49 clicks", s: "st-hoffmann-aeropress", dose: 15, temp: '', time: "2:30", notes: "Press for one more minute after 2:30." });
  addRecipe({ c: "cof-moka-tropical", m: "me-aeropress", g: "gr-kingrinder", gr: "1 turn + 40 clicks", s: "st-hoffmann-aeropress", dose: '', temp: '', time: "", notes: "" });
  addRecipe({ c: "cof-moka-tropical", m: "me-origami", g: "gr-kingrinder", gr: "2 turns + 10 clicks", s: "st-hoffmann", dose: '', temp: '', time: "", notes: "" });
  addRecipe({ c: "cof-moka-tropical", m: "me-b75", g: "gr-kingrinder", gr: "1 turn + 40 clicks", s: "st-hoffmann", dose: '', temp: '', time: "", notes: "" });
  addRecipe({ c: "cof-moka-irmaos-moscardini", m: "me-origami", g: "gr-kingrinder", gr: "2 turns + 20 clicks", s: "st-hoffmann", dose: '', temp: '', time: "", notes: "" });
  addRecipe({ c: "cof-moka-irmaos-moscardini", m: "me-origami", g: "gr-kingrinder", gr: "1 turn + 45 clicks", s: "st-hoffmann", dose: '', temp: '', time: "", notes: "Moka Clube method." });
  addRecipe({ c: "cof-moka-irmaos-moscardini", m: "me-esp-3bomber", g: "gr-kingrinder", gr: "1 turn", s: "st-espresso", dose: 20, temp: '', time: "", notes: "" });
  addRecipe({ c: "cof-brazuca-laranja", m: "me-origami", g: "gr-kingrinder", gr: "2 turns + 25 clicks", s: "st-hoffmann", dose: '', temp: '', time: "", notes: "" });
  addRecipe({ c: "cof-brazuca-laranja", m: "me-esp-3bomber", g: "gr-kingrinder", gr: "1 turn + 2 clicks", s: "st-espresso", dose: 18, temp: '', time: "", notes: "" });
  addRecipe({ c: "cof-brazuca-laranja", m: "me-b75", g: "gr-kingrinder", gr: "1 turn + 50 clicks", s: "st-hoffmann", dose: '', temp: '', time: "", notes: "" });
  addRecipe({ c: "cof-moka-grand-hotel", m: "me-esp-3bomber", g: "gr-kingrinder", gr: "1 turn + 7 clicks", s: "st-espresso", dose: 20, temp: '', time: "", notes: "" });
  addRecipe({ c: "cof-moka-grand-hotel", m: "me-origami", g: "gr-kingrinder", gr: "2 turns + 20 clicks", s: "st-hoffmann", dose: '', temp: '', time: "", notes: "" });
  addRecipe({ c: "cof-brazuca-chocolate-belga", m: "me-origami", g: "gr-kingrinder", gr: "2 turns + 40 clicks", s: "st-hoffmann", dose: '', temp: 94, time: "", notes: "" });
  addRecipe({ c: "cof-brazuca-chocolate-belga", m: "me-esp-3bomber", g: "gr-kingrinder", gr: "1 turn + 5 clicks", s: "st-espresso", dose: 18, temp: '', time: "", notes: "" });
  addRecipe({ c: "cof-moka-santa-luzia", m: "me-origami", g: "gr-kingrinder", gr: "2 turns + 20 clicks", s: "st-hoffmann", dose: '', temp: '', time: "", notes: "" });
  addRecipe({ c: "cof-moka-santa-luzia", m: "me-esp-3bomber", g: "gr-kingrinder", gr: "1 turn + 4 clicks", s: "st-espresso", dose: 18, temp: '', time: "", notes: "" });
  addRecipe({ c: "cof-moka-santa-luzia", m: "me-aeropress", g: "gr-timemore-c2", gr: "22 clicks", s: "st-hoffmann-aeropress", dose: '', temp: '', time: "", notes: "" });
  addRecipe({ c: "cof-moka-flor-de-cacau", m: "me-origami", g: "gr-kingrinder", gr: "2 turns + 15 clicks", s: "st-hoffmann", dose: '', temp: '', time: "3:20", notes: "" });
  addRecipe({ c: "cof-moka-salada-de-frutas", m: "me-origami", g: "gr-kingrinder", gr: "2 turns + 30 clicks", s: "st-tetsu-sweet", dose: '', temp: '', time: "", notes: "" });
  addRecipe({ c: "cof-moka-salada-de-frutas", m: "me-filtro-oster", g: "gr-kingrinder", gr: "1 turn", s: "st-hoffmann", dose: 18, temp: '', time: "", notes: "" });
  addRecipe({ c: "cof-moka-serra-da-canastra", m: "me-origami", g: "gr-kingrinder", gr: "2 turns + 50 clicks", s: "st-tetsu-sweet", dose: 20, temp: '', time: "", notes: "" });
  addRecipe({ c: "cof-cafe-das-pedras", m: "me-origami", g: "gr-kingrinder", gr: "2 turns + 35 clicks", s: "st-tetsu-sweet", dose: 20, temp: '', time: "", notes: "" });
  addRecipe({ c: "cof-moka-coopiata-bahia", m: "me-origami", g: "gr-kingrinder", gr: "2 turns + 40 clicks", s: "st-tetsu-sweet", dose: 18, temp: '', time: "", notes: "" });
  addRecipe({ c: "cof-moka-coopiata-bahia", m: "me-b75", g: "gr-kingrinder", gr: "2 turns + 20 clicks", s: "st-hoffmann", dose: 15, temp: '', time: "2:30", notes: "" });
  addRecipe({ c: "cof-moka-boa-vista-pinhal", m: "me-origami", g: "gr-kingrinder", gr: "2 turns + 55 clicks", s: "st-tetsu-sweet", dose: 18, temp: '', time: "", notes: "" });
  addRecipe({ c: "cof-moka-boa-vista-pinhal", m: "me-aeropress", g: "gr-kingrinder", gr: "2 turns + 50 clicks", s: "st-hoffmann-aeropress", dose: 12, temp: '', time: "", notes: "" });
  addRecipe({ c: "cof-moka-boa-vista-pinhal", m: "me-esp-3bomber", g: "gr-kingrinder", gr: "1 turn + 1 click", s: "st-espresso", dose: 18, temp: '', time: "", notes: "" });
  addRecipe({ c: "cof-moka-olhos-dagua", m: "me-origami", g: "gr-kingrinder", gr: "2 turns + 33 clicks", s: "st-tetsu-sweet", dose: 18, temp: '', time: "", notes: "" });
  addRecipe({ c: "cof-moka-olhos-dagua", m: "me-aeropress", g: "gr-kingrinder", gr: "2 turns + 40 clicks", s: "st-hoffmann-aeropress", dose: 12, temp: '', time: "", notes: "" });
  addRecipe({ c: "cof-moka-bala-de-caramelo", m: "me-origami", g: "gr-kingrinder", gr: "2 turns + 45 clicks", s: "st-tetsu-sweet", dose: 18, temp: '', time: "", notes: "" });
  addRecipe({ c: "cof-moka-bala-de-caramelo", m: "me-b75", g: "gr-kingrinder", gr: "2 turns + 50 clicks", s: "st-hoffmann", dose: 15, temp: '', time: "2:30", notes: "" });
  addRecipe({ c: "cof-moka-maca-do-amor", m: "me-origami", g: "gr-kingrinder", gr: "2 turns + 50 clicks", s: "st-tetsu-sweet", dose: 18, temp: '', time: "", notes: "" });
  addRecipe({ c: "cof-moka-maca-do-amor", m: "me-b75", g: "gr-kingrinder", gr: "2 turns + 40 clicks", s: "st-hoffmann", dose: 15, temp: '', time: "2:30", notes: "" });
  addRecipe({ c: "cof-moka-caldo-de-cana", m: "me-origami", g: "gr-kingrinder", gr: "2 turns + 30 clicks", s: "st-tetsu-sweet", dose: 18, temp: '', time: "", notes: "" });
  addRecipe({ c: "cof-moka-caldo-de-cana", m: "me-b75", g: "gr-kingrinder", gr: "2 turns + 40 clicks", s: "st-hoffmann", dose: 15, temp: '', time: "2:30", notes: "" });
  addRecipe({ c: "cof-moka-chocolate-trufado", m: "me-origami", g: "gr-kingrinder", gr: "2 turns + 25 clicks", s: "st-tetsu-sweet", dose: 18, temp: '', time: "", notes: "" });
  addRecipe({ c: "cof-moka-chocolate-trufado", m: "me-b75", g: "gr-kingrinder", gr: "2 turns + 5 clicks", s: "st-hoffmann", dose: 15, temp: '', time: "2:30", notes: "" });
  addRecipe({ c: "cof-ror-mokinha", m: "me-origami", g: "gr-kingrinder", gr: "2 turns + 30 clicks", s: "st-hoffmann", dose: 15, temp: 98, time: "", notes: "" });
  addRecipe({ c: "cof-ror-mokinha", m: "me-origami", g: "gr-kingrinder", gr: "2 turns + 25 clicks", s: "st-tetsu-sweet", dose: 18, temp: '', time: "", notes: "" });
  addRecipe({ c: "cof-ror-mokinha", m: "me-b75", g: "gr-kingrinder", gr: "1 turn + 55 clicks", s: "st-hoffmann", dose: 15, temp: '', time: "~2:45", notes: "" });
  addRecipe({ c: "cof-moka-bioma-moca", m: "me-origami", g: "gr-kingrinder", gr: "2 turns + 25 clicks", s: "st-tetsu-sweet", dose: 18, temp: '', time: "", notes: "" });
  addRecipe({ c: "cof-moka-bioma-moca", m: "me-b75", g: "gr-kingrinder", gr: "1 turn + 55 clicks", s: "st-hoffmann", dose: 15, temp: '', time: "2:20", notes: "" });
  addRecipe({ c: "cof-moka-bioma-moca", m: "me-esp-3bomber", g: "gr-kingrinder", gr: "1 turn", s: "st-espresso", dose: 18, temp: '', time: "", notes: "" });
  addRecipe({ c: "cof-moka-fazenda-tombado", m: "me-origami", g: "gr-kingrinder", gr: "2 turns + 25 clicks", s: "st-tetsu-sweet", dose: 18, temp: '', time: "", notes: "" });
  addRecipe({ c: "cof-moka-fazenda-tombado", m: "me-b75", g: "gr-kingrinder", gr: "2 turns + 5 clicks", s: "st-hoffmann", dose: 15, temp: '', time: "2:20", notes: "" });
  addRecipe({ c: "cof-moka-fazenda-cachoeira", m: "me-origami", g: "gr-kingrinder", gr: "2 turns + 50 clicks", s: "st-tetsu-sweet", dose: 18, temp: '', time: "", notes: "" });
  addRecipe({ c: "cof-moka-fazenda-cachoeira", m: "me-origami", g: "gr-kingrinder", gr: "2 turns", s: "st-hoffmann", dose: 15, temp: '', time: "", notes: "" });
  addRecipe({ c: "cof-moka-fazenda-cachoeira", m: "me-origami", g: "gr-kingrinder", gr: "2 turns + 10 clicks", s: "st-hoffmann", dose: 15, temp: 94, time: "2:55", notes: "" });
  addRecipe({ c: "cof-williams-rodrigo-mazzocco", m: "me-origami", g: "gr-kingrinder", gr: "2 turns + 35 clicks", s: "st-hoffmann", dose: 15, temp: 94, time: "", notes: "" });
  addRecipe({ c: "cof-moka-castanha-capixaba", m: "me-origami", g: "gr-kingrinder", gr: "2 turns + 10 clicks", s: "st-hoffmann", dose: 15, temp: 94, time: "", notes: "" });
  addRecipe({ c: "cof-moka-geisha-terracota", m: "me-origami", g: "gr-kingrinder", gr: "2 turns + 15 clicks", s: "st-hoffmann", dose: 15, temp: 94, time: "3:05", notes: "" });
  addRecipe({ c: "cof-moka-fazenda-engenho", m: "me-origami", g: "gr-kingrinder", gr: "2 turns + 10 clicks", s: "st-hoffmann", dose: 15, temp: 94, time: "", notes: "" });
  addRecipe({ c: "cof-lucca-fazenda-california", m: "me-origami", g: "gr-kingrinder", gr: "2 turns + 15 clicks", s: "st-hoffmann", dose: 15, temp: 94, time: "", notes: "" });
  addRecipe({ c: "cof-lucca-fazenda-california", m: "me-esp-3bomber", g: "gr-kingrinder", gr: "1 turn + 8 clicks", s: "st-espresso", dose: 18, temp: '', time: "", notes: "" });
  addRecipe({ c: "cof-lucca-pessego", m: "me-origami", g: "gr-kingrinder", gr: "2 turns + 45 clicks", s: "st-hoffmann", dose: 15, temp: 94, time: "3:05", notes: "" });
  addRecipe({ c: "cof-intelligenza-acorda-pra-vida", m: "me-origami", g: "gr-kingrinder", gr: "2 turns + 40 clicks", s: "st-hoffmann", dose: 15, temp: 94, time: "3:10–3:15", notes: "" });
  addRecipe({ c: "cof-intelligenza-acorda-pra-vida", m: "me-esp-3bomber", g: "gr-kingrinder", gr: "1 turn + 8 clicks", s: "st-espresso", dose: 18, temp: '', time: "", notes: "" });
  addRecipe({ c: "cof-coffeepp-solos-vulcanicos", m: "me-origami", g: "gr-kingrinder", gr: "2 turns + 24 clicks", s: "st-hoffmann", dose: 15, temp: '', time: "3:05", notes: "" });
  addRecipe({ c: "cof-coffeepp-solos-vulcanicos", m: "me-b75", g: "gr-kingrinder", gr: "2 turns + 20 clicks", s: "st-hoffmann", dose: 15, temp: '', time: "2:45", notes: "" });
  addRecipe({ c: "cof-noname-fazenda-sertao", m: "me-origami", g: "gr-kingrinder", gr: "2 turns + 40 clicks", s: "st-hoffmann", dose: 15, temp: 94, time: "3:00", notes: "" });
  addRecipe({ c: "cof-lucca-sitio-vinhedo", m: "me-origami", g: "gr-kingrinder", gr: "2 turns + 2 clicks", s: "st-hoffmann", dose: 15, temp: 98, time: "2:55", notes: "" });
  addRecipe({ c: "cof-sabino-gabriel-lamounier", m: "me-origami", g: "gr-kingrinder", gr: "2 turns + 45 clicks", s: "st-hoffmann", dose: 15, temp: 94, time: "3:20", notes: "Slow feed (pour slowly)." });
  addRecipe({ c: "cof-sabino-gabriel-lamounier", m: "me-v60", g: "gr-kingrinder", gr: "3 turns", s: "st-hoffmann", dose: 16, temp: 92, time: "3:05", notes: "Stir during the bloom." });
  addRecipe({ c: "cof-sabino-gabriel-lamounier", m: "me-b75", g: "gr-kingrinder", gr: "2 turns + 25 clicks", s: "st-hoffmann", dose: 15, temp: 98, time: "", notes: "" });
  addRecipe({ c: "cof-lucca-caffe-nato", m: "me-origami", g: "gr-kingrinder", gr: "2 turns + 38 clicks", s: "st-hoffmann", dose: 15, temp: 94, time: "3:05", notes: "" });
  addRecipe({ c: "cof-lucca-rio-brilhante", m: "me-origami", g: "gr-kingrinder", gr: "2 turns", s: "st-hoffmann", dose: 15, temp: 94, time: "2:55", notes: "" });
  addRecipe({ c: "cof-lucca-california-perola-negra", m: "me-origami", g: "gr-kingrinder", gr: "2 turns + 5 clicks", s: "st-hoffmann", dose: 15, temp: 94, time: "3:10", notes: "Stir during the bloom." });
  addRecipe({ c: "cof-lucca-labareda", m: "me-origami", g: "gr-kingrinder", gr: "1 turn + 55 clicks", s: "st-hoffmann", dose: 15, temp: 94, time: "3:00", notes: "" });
  addRecipe({ c: "cof-moka-fazenda-capadocia", m: "me-origami", g: "gr-kingrinder", gr: "2 turns + 5 clicks", s: "st-hoffmann", dose: 15, temp: 94, time: "3:10", notes: "" });
  addRecipe({ c: "cof-moka-fazenda-capadocia", m: "me-esp-3bomber", g: "gr-kingrinder", gr: "55 clicks", s: "st-espresso", dose: 18, temp: '', time: "", notes: "" });
  addRecipe({ c: "cof-moka-sitio-palmito", m: "me-origami", g: "gr-kingrinder", gr: "1 turn + 58 clicks", s: "st-hoffmann", dose: 15, temp: 94, time: "3:10", notes: "" });
  addRecipe({ c: "cof-moka-sitio-palmito", m: "me-aeropress", g: "gr-kingrinder", gr: "1 turn + 45 clicks", s: "st-hoffmann-aeropress", dose: 12, temp: 98, time: "3:00", notes: "Finish the brew by 3:00." });
  addRecipe({ c: "cof-five-nosso-talhao", m: "me-origami", g: "gr-kingrinder", gr: "1 turn + 37 clicks", s: "st-hoffmann", dose: 15, temp: 94, time: "3:15", notes: "" });
  addRecipe({ c: "cof-lucca-honey-coffee-moka", m: "me-origami", g: "gr-kingrinder", gr: "2 turns + 25 clicks", s: "st-hoffmann", dose: 15, temp: 94, time: "3:10", notes: "" });
  addRecipe({ c: "cof-lucca-fazenda-samambaia", m: "me-origami", g: "gr-kingrinder", gr: "2 turns + 40 clicks", s: "st-hoffmann", dose: 15, temp: 94, time: "3:15", notes: "" });
  addRecipe({ c: "cof-five-vista-do-brigadeiro", m: "me-origami", g: "gr-kingrinder", gr: "2 turns + 40 clicks", s: "st-hoffmann", dose: 15, temp: 94, time: "3:25", notes: "" });
  addRecipe({ c: "cof-lucca-forquilha-florada-setembro", m: "me-origami", g: "gr-kingrinder", gr: "2 turns + 25 clicks", s: "st-hoffmann", dose: 15, temp: 94, time: "3:00", notes: "" });
  addRecipe({ c: "cof-lucca-fazenda-cariama", m: "me-origami", g: "gr-kingrinder", gr: "2 turns + 20 clicks", s: "st-hoffmann", dose: 15, temp: 96, time: "3:10", notes: "" });
  addRecipe({ c: "cof-arbor-10-anos", m: "me-origami", g: "gr-kingrinder", gr: "1 turn + 55 clicks", s: "st-hoffmann", dose: 15, temp: 94, time: "2:45", notes: "" });
  addRecipe({ c: "cof-leve-cafeina", m: "me-origami", g: "gr-kingrinder", gr: "2 turns + 15 clicks", s: "st-hoffmann", dose: 15, temp: 96, time: "3:10", notes: "" });
  addRecipe({ c: "cof-sabino-nivaldo-rocha", m: "me-origami", g: "gr-kingrinder", gr: "2 turns + 25 clicks", s: "st-hoffmann", dose: 15, temp: 94, time: "3:00", notes: "" });
  addRecipe({ c: "cof-sabino-nivaldo-rocha", m: "me-aeropress", g: "gr-kingrinder", gr: "2 turns + 15 clicks", s: "st-hoffmann-aeropress", dose: 15, temp: 96, time: "", notes: "Swirl at 1:45; press between 2:00 and 2:30–2:45." });
  addRecipe({ c: "cof-arbor-laranjinha", m: "me-origami", g: "gr-kingrinder", gr: "2 turns + 45 clicks", s: "st-hoffmann", dose: 15, temp: 96, time: "3:05", notes: "" });
  addRecipe({ c: "cof-sabino-thais-paiva", m: "me-v60", g: "gr-kingrinder", gr: "2 turns + 50 clicks", s: "st-hoffmann", dose: 15, temp: 94, time: "2:50", notes: "" });
  addRecipe({ c: "cof-williams-gabriel-lamounier", m: "me-v60", g: "gr-kingrinder", gr: "1 turn + 57 clicks", s: "st-hoffmann", dose: 15, temp: 94, time: "3:10", notes: "" });

  return { version: 1, seedVersion: SEED_VERSION, pristine: true, coffees: coffees, grinders: grinders, methods: methods, styles: styles, recipes: recipes };
}

/* ---------------------------------------------------------
   3. Entity definitions (generic, so new kinds are cheap)
   --------------------------------------------------------- */

var ENTITIES = {
  // Listed first so the Library manager's tabs read in the same order the
  // recipe form asks for things: roaster, then coffee, then the gear.
  roaster: {
    coll: 'roasters', label: 'Roaster', plural: 'Roasters', ref: 'roasterId',
    fields: [
      { k: 'name', l: 'Name', ph: 'Moka Clube', req: true },
      { k: 'location', l: 'Location', ph: 'City, country' }
    ],
    meta: function (e) { return e.location || ''; },
    // Roasters are referenced by coffees, not recipes, so the usage count
    // shown in the Library and the delete warning has to look there instead.
    usedBy: function (id) {
      return state.coffees.filter(function (c) { return c.roasterId === id; }).length;
    },
    usedLabel: 'coffee'
  },
  coffee: {
    coll: 'coffees', label: 'Coffee', plural: 'Coffees', ref: 'coffeeId',
    fields: [
      { k: 'name', l: 'Name', ph: 'Ethiopia Guji', req: true },
      { k: 'roasterName', l: 'Roaster', ph: 'Start typing — reuses a roaster or creates it', kind: 'autocomplete' },
      { k: 'origin', l: 'Origin', ph: 'Region, country' },
      { k: 'country', l: 'Country', kind: 'country' },
      { k: 'altitude', l: 'Altitude', ph: '1,200 m' },
      { k: 'process', l: 'Process', ph: 'Washed / Natural / Honey' },
      { k: 'roast', l: 'Roast level', ph: 'Light / Medium / Dark' },
      { k: 'varietal', l: 'Varietal', ph: 'Caturra, Geisha…' },
      { k: 'notes', l: 'Tasting notes', ph: 'Peach, bergamot, jasmine', area: true }
    ],
    meta: function (e) { return [roasterNameOf(e), e.origin, e.process].filter(Boolean).join(' · '); }
  },
  grinder: {
    coll: 'grinders', label: 'Grinder', plural: 'Grinders', ref: 'grinderId',
    fields: [
      { k: 'name', l: 'Name', ph: 'KINGrinder K6', req: true },
      { k: 'kind', l: 'Type', ph: 'Hand grinder / Electric' },
      { k: 'unit', l: 'Setting unit', ph: 'clicks, numbers, marks' },
      { k: 'notes', l: 'Notes', ph: 'Burr type, reference settings…', area: true }
    ],
    meta: function (e) { return [t(e.kind), e.unit ? t('in') + ' ' + e.unit : ''].filter(Boolean).join(' · '); }
  },
  method: {
    coll: 'methods', label: 'Brewing method', plural: 'Methods', ref: 'methodId',
    fields: [
      { k: 'name', l: 'Name', ph: 'Chemex', req: true },
      { k: 'kind', l: 'Type', kind: 'choice', choices: function () { return METHOD_TYPES; }, read: typeFromText, req: true },
      { k: 'ratio', l: 'Typical ratio', ph: '16', kind: 'ratio' },
      { k: 'notes', l: 'Notes', ph: 'Filter, kettle, gear…', area: true }
    ],
    meta: function (e) { return [t(e.kind), e.ratio].filter(Boolean).join(' · '); }
  },
  style: {
    coll: 'styles', label: 'Recipe style', plural: 'Recipe styles', ref: 'styleId',
    fields: [
      { k: 'name', l: 'Name', ph: 'Lance Hedrick — Ultra', req: true },
      { k: 'author', l: 'Author', ph: 'Who devised it' },
      { k: 'notes', l: 'Description', ph: 'What this recipe is going for', area: true }
    ],
    meta: function (e) { return e.author || ''; }
  }
};

/* Roasters used to be a free-text field on each coffee. They're a real entity
   now — a location has nowhere to live on a bare string, and the same roaster
   spelled two ways used to read as two roasters. This promotes the old
   strings on load: one roaster record per distinct name, each coffee pointed
   at it. Idempotent and safe to run on every load, including on libraries
   that have already been through it and on freshly seeded ones.

   The legacy `coffee.roaster` string is deliberately left in place rather
   than deleted: it costs nothing, and it means a library written by this
   version still opens correctly in a tab running the previous one. */
var libraryMigrated = false;

function normalizeLibrary(lib) {
  if (!lib) return lib;
  libraryMigrated = false;
  ['coffees', 'grinders', 'methods', 'styles', 'recipes', 'roasters'].forEach(function (k) {
    if (!Array.isArray(lib[k])) lib[k] = [];
  });

  /* Add built-in styles the library doesn't have yet. The SEED_VERSION path
     can't do this: it only re-seeds *pristine* libraries, and any account
     that has ever saved anything is no longer pristine — so a style added
     after someone started using the app would never reach them. This is
     additive and never removes or overwrites, and the version marker means
     it runs once per library, so deleting a style you don't want makes it
     stay gone. */
  if ((lib.builtinStylesVersion || 0) < BUILTIN_STYLES_VERSION) {
    var haveStyle = {};
    lib.styles.forEach(function (st) { haveStyle[st.id] = true; });
    builtinStyles().forEach(function (st) {
      if (!haveStyle[st.id]) lib.styles.push(st);
    });
    // Renames of built-in styles, applied only where the old name is still
    // in place — if you renamed it yourself, that is your name for it.
    [['st-hoffmann', 'James Hoffmann', 'James Hoffmann V60'],
     ['st-hedrick-v60', 'Lance Hendrick V60', 'Lance Hedrick V60']].forEach(function (ren) {
      var st = lib.styles.filter(function (x) { return x.id === ren[0]; })[0];
      if (st && st.name === ren[1]) st.name = ren[2];
    });
    lib.styles.forEach(function (st) {
      if (st.id === 'st-hedrick-v60' && st.author === 'Lance Hendrick') st.author = 'Lance Hedrick';
    });

    /* The Hoffmann AeroPress schedule used to hide inside the V60 style,
       which switched on the method behind the scenes. Now that it is a
       style of its own, recipes relying on that switch have to be pointed
       at it — otherwise they would quietly lose the steps they have always
       shown. Matched on the method's own name, since a library can carry
       several AeroPress methods under different ids. */
    var aeroIds = {};
    lib.methods.forEach(function (me) {
      if (/aeropress/i.test(me.name || '')) aeroIds[me.id] = true;
    });
    lib.recipes.forEach(function (r) {
      if (r.styleId === 'st-hoffmann' && aeroIds[r.methodId]) r.styleId = 'st-hoffmann-aeropress';
    });
    lib.builtinStylesVersion = BUILTIN_STYLES_VERSION;
    libraryMigrated = true;
  }

  var byName = {};
  lib.roasters.forEach(function (ro) { byName[(ro.name || '').trim().toLowerCase()] = ro; });

  lib.coffees.forEach(function (c) {
    if (c.roasterId && byName[String(c.roasterId)]) return;
    var name = (c.roaster || '').trim();
    if (!name) return;
    // Already pointing at a roaster that exists? Nothing to do.
    if (c.roasterId && lib.roasters.some(function (ro) { return ro.id === c.roasterId; })) return;
    var key = name.toLowerCase();
    var found = byName[key];
    if (!found) {
      found = { id: uid('roa'), name: name, location: '' };
      lib.roasters.push(found);
      byName[key] = found;
    }
    c.roasterId = found.id;
    libraryMigrated = true;
  });

  return lib;
}

function coll(type) { return state[ENTITIES[type].coll]; }
function findIn(type, id) {
  var list = coll(type);
  for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
  return null;
}
function nameOf(type, id) { var e = findIn(type, id); return e ? e.name : '—'; }
function recipeById(id) {
  for (var i = 0; i < state.recipes.length; i++) if (state.recipes[i].id === id) return state.recipes[i];
  return null;
}

/* ---------------------------------------------------------
   4. Recipe-style presets (scale to the chosen dose & water)
   --------------------------------------------------------- */

function g(n) { return Math.round(n); }

// Styles whose pouring steps are owned by a built-in formula. These never store
// hand-written steps — the schedule is derived from dose/water/method on render.
// A style can be formula-owned and still yield no steps (Espresso, moka pot).
var FORMULA_STYLES = {
  'st-hoffmann': true,
  'st-hoffmann-aeropress': true,
  'st-tetsu-sweet': true,
  'st-tetsu-acid': true,
  'st-tetsu-strength': true,
  'st-espresso': true
};

function hasFormula(styleId) { return FORMULA_STYLES[styleId] === true; }

function preset(styleId, dose, water, methodName) {
  dose = Number(dose) || 15;
  water = Number(water) || dose * 16;
  var m = (methodName || '').toLowerCase();

  // Espresso is dialled in by dose, grind and shot time — there is no pour schedule.
  if (styleId === 'st-espresso') return [];

  // James Hoffmann's "Ultimate AeroPress": everything in at once, steep to
  // 2:00, swirl, let it settle, then press gently over about 30 seconds.
  if (styleId === 'st-hoffmann-aeropress') {
    return [
      { t: '0:00', label: 'Add the coffee, then pour all the water in one go.', water: g(water), pour: 10 },
      { t: '0:15', label: 'Insert the plunger just enough to seal, then leave it alone.', water: 0 },
      { t: '2:00', label: 'Swirl gently with the plunger in place, then wait 30 seconds.', water: 0 },
      { t: '2:30', label: 'Press slowly and evenly — about 30 seconds.', water: 0 }
    ];
  }

  if (styleId === 'st-hoffmann') {
    if (m.indexOf('espresso') > -1 || m.indexOf('moka') > -1) return [];
    // James Hoffmann's V60: five equal pours (each a fifth of the total
    // water) at 0:00, 0:45, 1:10, 1:30 and 1:50, then let it draw down —
    // no stirring needed. Each pour goes in over 10 seconds (`pour`), then
    // you wait for the next one.
    var fifth = g(water / 5);
    return [
      { t: '0:00', label: 'Bloom — pour the first fifth of the water.', water: fifth, pour: 10 },
      { t: '0:45', label: 'Pour the second fifth.', water: fifth, pour: 10 },
      { t: '1:10', label: 'Pour the third fifth.', water: fifth, pour: 10 },
      { t: '1:30', label: 'Pour the fourth fifth.', water: fifth, pour: 10 },
      { t: '1:50', label: 'Pour the final fifth, then let it draw down — no stirring needed.', water: g(water) - fifth * 4, pour: 10 }
    ];
  }

  // Tetsu Kasuya 4:6 — first 40% sets flavour, last 60% sets strength.
  var forty = water * 0.4, sixty = water * 0.6, a, b, rest, out, i;
  if (styleId === 'st-tetsu-sweet') { a = forty * 5 / 12; b = forty * 7 / 12; rest = 3; }
  else if (styleId === 'st-tetsu-acid') { a = forty * 7 / 12; b = forty * 5 / 12; rest = 3; }
  else if (styleId === 'st-tetsu-strength') { a = forty / 2; b = forty / 2; rest = 3; }
  else return [];

  out = [
    { t: '0:00', label: 'Pour 1 — the first 40% shapes the flavour balance.', water: g(a) },
    { t: '0:45', label: 'Pour 2 — completes the first 40%.', water: g(b) }
  ];
  for (i = 0; i < rest; i++) {
    out.push({
      t: mmss(90 + i * 45),
      label: 'Pour ' + (i + 3) + ' — the last 60% builds strength.',
      water: g(sixty / rest)
    });
  }
  return out;
}

/* ---------------------------------------------------------
   5. Small helpers
   --------------------------------------------------------- */

/* ---------------------------------------------------------
   Language

   One dictionary keyed on the English string itself, so t() falls back to
   its own argument and an untranslated string still reads correctly rather
   than showing a missing key.

   That single mechanism covers the built-in pouring steps too. They are
   library data, not interface text, but they are also *our* data — and
   because the lookup is by exact match, a step you have edited no longer
   matches anything and is left in your own words. Nothing you typed is
   ever translated: values scanned off a bag, coffee names, tasting notes
   and grind settings are yours, and stay exactly as entered.

   The language follows the device unless it has been set explicitly. */
var LANG_KEY = 'brewLang';

function deviceLang() {
  var list = navigator.languages && navigator.languages.length
    ? navigator.languages : [navigator.language || 'en'];
  for (var i = 0; i < list.length; i++) {
    if (/^pt\b/i.test(list[i])) return 'pt';
    if (/^en\b/i.test(list[i])) return 'en';
  }
  return 'en';
}

var langChoice = (function () {
  try { return localStorage.getItem(LANG_KEY) || 'auto'; } catch (e) { return 'auto'; }
})();

var LANG = langChoice === 'auto' ? deviceLang() : langChoice;

/* Dates and any other Intl formatting follow the app's language, not the
   browser's. Passing undefined as the locale — which is what the home
   screen's date did — means setting the app to Português leaves the date
   in whatever the device is set to. */
function locale() {
  return LANG === 'pt' ? 'pt-BR' : 'en-GB';
}

function setLang(choice) {
  langChoice = choice;
  LANG = choice === 'auto' ? deviceLang() : choice;
  try { localStorage.setItem(LANG_KEY, choice); } catch (e) { /* private mode */ }
  document.documentElement.setAttribute('lang', LANG);
}

function t(s) {
  if (LANG === 'en' || s == null) return s;
  var table = TRANSLATIONS[LANG];
  if (!table) return s;
  if (Object.prototype.hasOwnProperty.call(table, s)) return table[s];
  // Steps built from a formula count upward — "Pour 3 — the last 60%…" —
  // so the number is lifted out, the shape looked up, and the number put
  // back. Only shapes actually in the dictionary can match, so a step you
  // wrote yourself is untouched.
  var num = null;
  var shape = String(s).replace(/\d+/, function (d) { num = d; return '{n}'; });
  if (num !== null && Object.prototype.hasOwnProperty.call(table, shape)) {
    return table[shape].replace('{n}', num);
  }
  return s;
}

// Plural helper: English and Portuguese both take a bare -s here, but the
// noun itself differs, so both forms are looked up rather than assembled.
function tPlural(n, one, many) {
  return n === 1 ? t(one) : t(many);
}

var TRANSLATIONS = {
  pt: {
    // --- shell and menu ---
    'Home': 'Início',
    'Ranking': 'Ranking',
    'Best in the cup': 'Melhores na xícara',
    'Your coffees ranked by average cup score across every recipe that uses them.': 'Seus cafés ordenados pela nota média em todas as receitas que os usam.',
    'Nothing scored yet': 'Nada avaliado ainda',
    'Give a brew a cup score and the coffee joins the ranking. Two or three is enough to see which bags are worth buying again.': 'Dê uma nota a um preparo e o café entra no ranking. Dois ou três já bastam para ver quais pacotes valem repetir.',
    'Start with the one you just opened': 'Comece pela que você acabou de abrir',
    'The rest': 'Os demais',
    'Brewing for': 'Preparando para',
    'Ratio locked': 'Proporção travada',
    'Less coffee': 'Menos café',
    'More coffee': 'Mais café',
    'g coffee': 'g de café',
    'g water': 'g de água',
    'Scaled for this brew only — the recipe keeps': 'Ajustado só para este preparo — a receita continua com',
    'Change the dose and every pour below rescales.': 'Mude a dose e todos os despejos se ajustam.',
    'Reset': 'Desfazer',
    'Roasted by': 'Torrado por',
    'Start brewing': 'Começar a preparar',
    'Time': 'Tempo',
    'Back': 'Voltar',
    'Tasting notes': 'Notas de prova',
    'No steps recorded —': 'Nenhum passo registrado —',
    'add them': 'adicione',
    'Method type': 'Tipo de método',
    'Pour over': 'Coado',
    'Pressure': 'Pressão',
    'Immersion': 'Imersão',
    'Drip filter': 'Cafeteira',
    'Stovetop': 'Fogão',
    'grams': 'gramas',
    'water': 'água',
    'shot': 'extração',
    'Search': 'Buscar',
    'Search recipes': 'Buscar receitas',
    'Show options': 'Mostrar opções',
    'Tap to search': 'Toque para buscar',
    'Search ': 'Buscar ',
    'Try a shorter search, or clear it to see all ': 'Tente uma busca mais curta, ou limpe para ver todos os ',
    'avg score': 'nota média',
    'scored': 'avaliadas',
    'with no score yet. Rate a brew and it joins the ranking.': 'sem nota ainda. Avalie um preparo e ele entra no ranking.',
    'Account': 'Conta',
    'Export data': 'Exportar dados',
    'Backup': 'Backup',
    'Device': 'Dispositivo',
    // --- greeting and home ---
    'Morning': 'Bom dia',
    'Afternoon': 'Boa tarde',
    'Evening': 'Boa noite',
    'What are you': 'O que você vai',
    'brewing': 'preparar',
    'today?': 'hoje?',
    'roaster': 'torrefação',
    'roasters': 'torrefações',
    'All': 'Todos',
    'All recipes': 'Todas as receitas',
    'Recent': 'Recentes',
    'Matching recipes': 'Receitas encontradas',
    'Brew': 'Preparar',
    'Open': 'Abrir',
    'opened': 'aberta',
    'Coffees, roasters and gear your recipes refer to. Edit one here and every recipe using it follows.': 'Cafés, torrefações e equipamentos que suas receitas usam. Edite aqui e toda receita que os usa acompanha.',
    'Pouring now': 'Despejando agora',
    'Now': 'Agora',
    'Done': 'Pronto',
    // --- sign-in ---
    'Every recipe you have dialled in, on every device.': 'Cada receita que você ajustou, em todos os aparelhos.',
    'Sign in to open your library — pour schedules scale themselves to whatever dose you brew today.': 'Entre para abrir sua biblioteca — os despejos se ajustam à dose que você preparar hoje.',
    'Pour steps computed live from the recipe style': 'Despejos calculados na hora a partir do estilo da receita',
    'Real-time sync, nothing to save by hand': 'Sincronização em tempo real, nada para salvar à mão',
    'Your library stays private to your account': 'Sua biblioteca fica privada na sua conta',
    'Open to anyone with a Google account. Your recipes are never shared between accounts.': 'Aberto a qualquer conta Google. Suas receitas nunca são compartilhadas entre contas.',
    'Pick up where you left off': 'Continue de onde parou',
    'just now': 'agora mesmo',
    'min ago': 'min atrás',
    'hour ago': 'hora atrás',
    'hours ago': 'horas atrás',
    'yesterday': 'ontem',
    'days ago': 'dias atrás',
    'Library': 'Biblioteca',
    'Add recipe': 'Adicionar receita',
    'Export data (.json)': 'Exportar dados (.json)',
    'Import data…': 'Importar dados…',
    'Sign out': 'Sair',
    'Reset library…': 'Redefinir biblioteca…',
    'Language': 'Idioma',
    'Appearance': 'Aparência',
    'Dark': 'Escuro',
    'Light': 'Claro',
    'Device language': 'Idioma do dispositivo',
    'Account menu': 'Menu da conta',
    'Back to top': 'Voltar ao topo',
    'Synced across your signed-in devices.': 'Sincronizado nos seus dispositivos.',
    // Coffee journey: badges and the origins map
    'Badges': 'Conquistas',
    '{n} of {total} unlocked': '{n} de {total} desbloqueadas',
    'Badge unlocked: {name}': 'Conquista desbloqueada: {name}',
    '{n} badges unlocked': '{n} conquistas desbloqueadas',
    'Unlocked': 'Desbloqueada',
    'Locked': 'Bloqueada',
    'New': 'Nova',
    'Unlocked on {date}': 'Desbloqueada em {date}',
    'Pressure brew': 'Sob pressão',
    'Steep & wait': 'Infusão e espera',
    'Slow & steady': 'Devagar e sempre',
    'On the stove': 'No fogão',
    'Twelve hours': 'Doze horas',
    'Plunge & press': 'Desça e pressione',
    'Every method': 'Todos os métodos',
    'Two origins': 'Duas origens',
    'Not yet': 'Ainda não',
    'First recipe': 'Primeira receita',
    'Pro barista': 'Barista Pro',
    'Explorer': 'Explorador',
    'Moka': 'Moka',
    'Unlocks with the first recipe you save — any coffee, any method.': 'Desbloqueia com a primeira receita que você salvar — qualquer café, qualquer método.',
    'Unlocks with a recipe on a method whose type is {type}.': 'Desbloqueia com uma receita num método do tipo {type}.',
    'Unlocks once you have a recipe on each of the six kinds of method the app knows.': 'Desbloqueia quando você tiver uma receita em cada um dos seis tipos de método que o app conhece.',
    'Unlocks once your recipes use beans from at least two countries. A coffee’s country is its Country field, or the country its origin names.': 'Desbloqueia quando suas receitas usarem grãos de pelo menos dois países. O país de um café é o campo País, ou o país que a origem cita.',
    'Add a recipe with the + button.': 'Adicione uma receita pelo botão +.',
    '{count} with this kind of method so far.': '{count} com este tipo de método até agora.',
    'Save a recipe with your {method} to unlock it.': 'Salve uma receita com seu {method} para desbloquear.',
    'None of your methods is a {type} yet. Add one under Library › Methods, then save a recipe with it.': 'Nenhum dos seus métodos é do tipo {type} ainda. Adicione um em Biblioteca › Métodos e salve uma receita com ele.',
    '{n} of {total} kinds of method so far.': '{n} de {total} tipos de método até agora.',
    '{n} of 2 countries so far.': '{n} de 2 países até agora.',
    'Recipes using a coffee with no country: {n}. Set the country on those coffees to count them.': 'Receitas com café sem país: {n}. Defina o país desses cafés para contá-las.',
    'Coffee origins': 'Origens dos cafés',
    'country': 'país',
    'countries': 'países',
    'Country': 'País',
    'Set a country on your coffees to see where your beans come from.': 'Defina o país dos seus cafés para ver de onde vêm seus grãos.',
    'Filters': 'Filtros',
    'Favourites only': 'Só favoritos',
    'No matches': 'Nenhum resultado',
    'Show': 'Mostrar',
    'Rate': 'Avaliar',
    'Toggle favourite': 'Favoritar',
    'Devised by': 'Criado por',
    'Add a brew time or pouring steps to time this one.': 'Adicione um tempo de preparo ou etapas para cronometrar esta receita.',
    'Breadcrumb': 'Navegação',
    'Step {n} time': 'Tempo da etapa {n}',
    'Move step {n} earlier': 'Mover a etapa {n} para cima',
    'Move step {n} later': 'Mover a etapa {n} para baixo',
    'Remove step {n}': 'Remover a etapa {n}',
    'This style’s steps come from its built-in formula and rescale to each recipe’s dose and water automatically — there’s nothing to write by hand.': 'As etapas deste estilo vêm da sua fórmula e se ajustam à dose e à água de cada receita — não há nada a escrever à mão.',
    'Some times run backwards — reorder the steps so the brew reads start to finish.': 'Alguns tempos voltam para trás — reordene as etapas para o preparo seguir do início ao fim.',
    'How did it taste?': 'Como ficou o sabor?',
    'Sour': 'Azedo',
    'Balanced': 'Equilibrado',
    'Bitter': 'Amargo',
    '1–2 clicks': '1–2 cliques',
    '2–3 clicks': '2–3 cliques',
    'half a step': 'meio passo',
    '1 step': '1 passo',
    'a little': 'um pouco',
    'Dialled in — keep these settings.': 'No ponto — mantenha estes ajustes.',
    'Grind {step} finer next time.': 'Na próxima, moa {step} mais fino.',
    'Grind {step} coarser next time.': 'Na próxima, moa {step} mais grosso.',
    'Or let the shot run 2–3 s longer.': 'Ou deixe a extração correr 2–3 s a mais.',
    'Or stop the shot 2–3 s earlier.': 'Ou pare a extração 2–3 s antes.',
    'Or steep 30 s longer.': 'Ou deixe em infusão 30 s a mais.',
    'Or steep 30 s less.': 'Ou deixe em infusão 30 s a menos.',
    'Or start with hotter water in the base.': 'Ou comece com água mais quente na base.',
    'Or take it off the heat sooner.': 'Ou tire do fogo mais cedo.',
    'Or brew 1–2 °C hotter.': 'Ou use a água 1–2 °C mais quente.',
    'Or brew 1–2 °C cooler.': 'Ou use a água 1–2 °C mais fria.',
    'Sour usually means the water pulled too little from the coffee.': 'Azedo costuma indicar que a água extraiu pouco do café.',
    'Bitter usually means it pulled too much.': 'Amargo costuma indicar que extraiu demais.',
    'Now: {grind}': 'Agora: {grind}',
    'Dialling in': 'Ajuste fino',
    'Last cup': 'Última xícara',
    'What worked, what to change next time…': 'O que funcionou, o que mudar na próxima vez…',
    '1,200 m': '1.200 m',
    // --- home ---
    'Your brewing library': 'Sua biblioteca de preparos',
    'recipe': 'receita',
    'recipes': 'receitas',
    'coffee': 'café',
    'coffees': 'cafés',
    'across': 'em',
    'Filter to find the one you want, then brew it.': 'Filtre para encontrar a que você quer e prepare.',
    'Search recipes…': 'Buscar receitas…',
    'Favourites': 'Favoritas',
    'More filters': 'Mais filtros',
    'Sort recipes': 'Ordenar receitas',
    'Newest first': 'Mais recentes',
    'Oldest first': 'Mais antigas',
    'Top rated': 'Melhor avaliadas',
    'A–Z': 'A–Z',
    'Clear': 'Limpar',
    'Clear filters': 'Limpar filtros',
    'Clear search': 'Limpar busca',
    'Nothing matches those filters': 'Nada corresponde a esses filtros',
    'No recipes yet': 'Nenhuma receita ainda',
    'Try clearing a filter or two to see the rest of your library.': 'Tente limpar um filtro ou dois para ver o resto da sua biblioteca.',
    'Add your first brew — coffee, grinder, method, recipe style and the pour schedule.': 'Adicione seu primeiro preparo — café, moedor, método, estilo de receita e o cronograma de despejos.',
    'Nothing matches': 'Nada corresponde a',
    // --- filter fields ---
    'All coffees': 'Todos os cafés',
    'All grinders': 'Todos os moedores',
    'All methods': 'Todos os métodos',
    'All recipe styles': 'Todos os estilos',
    'Filter by coffee': 'Filtrar por café',
    'Filter by roaster': 'Filtrar por torrefação',
    'Filter by grinder': 'Filtrar por moedor',
    'Filter by brewing method': 'Filtrar por método de preparo',
    'Filter by recipe style': 'Filtrar por estilo de receita',
    'Show all coffees': 'Mostrar todos os cafés',
    'Show all roasters': 'Mostrar todas as torrefações',
    'Show all grinders': 'Mostrar todos os moedores',
    'Show all methods': 'Mostrar todos os métodos',
    'Show all recipe styles': 'Mostrar todos os estilos de receita',
    // --- entities ---
    'Roaster': 'Torrefação',
    'Roasters': 'Torrefações',
    'roaster': 'torrefação',
    'roasters': 'torrefações',
    'Coffee': 'Café',
    'Coffees': 'Cafés',
    'Grinder': 'Moedor',
    'Grinders': 'Moedores',
    'grinder': 'moedor',
    'grinders': 'moedores',
    'Brewing method': 'Método de preparo',
    'Methods': 'Métodos',
    'brewing method': 'método de preparo',
    'methods': 'métodos',
    'Recipe style': 'Estilo de receita',
    'Recipe styles': 'Estilos de receita',
    'recipe style': 'estilo de receita',
    'recipe styles': 'estilos de receita',
    // --- entity phrases ---
    'Add coffee': 'Adicionar café',
    'Edit coffee': 'Editar café',
    'Delete coffee': 'Excluir café',
    'Coffee saved.': 'Café salvo.',
    'Coffee deleted.': 'Café excluído.',
    'Add your first coffee.': 'Adicione seu primeiro café.',
    'Add roaster': 'Adicionar torrefação',
    'Edit roaster': 'Editar torrefação',
    'Delete roaster': 'Excluir torrefação',
    'Roaster saved.': 'Torrefação salva.',
    'Roaster deleted.': 'Torrefação excluída.',
    'Add your first roaster.': 'Adicione sua primeira torrefação.',
    'Add grinder': 'Adicionar moedor',
    'Edit grinder': 'Editar moedor',
    'Delete grinder': 'Excluir moedor',
    'Grinder saved.': 'Moedor salvo.',
    'Grinder deleted.': 'Moedor excluído.',
    'Add your first grinder.': 'Adicione seu primeiro moedor.',
    'Add brewing method': 'Adicionar método de preparo',
    'Edit brewing method': 'Editar método de preparo',
    'Delete brewing method': 'Excluir método de preparo',
    'Brewing method saved.': 'Método de preparo salvo.',
    'Brewing method deleted.': 'Método de preparo excluído.',
    'Add your first brewing method.': 'Adicione seu primeiro método de preparo.',
    'Add recipe style': 'Adicionar estilo de receita',
    'Edit recipe style': 'Editar estilo de receita',
    'Delete recipe style': 'Excluir estilo de receita',
    'Recipe style saved.': 'Estilo de receita salvo.',
    'Recipe style deleted.': 'Estilo de receita excluído.',
    'Add your first recipe style.': 'Adicione seu primeiro estilo de receita.',
    // --- fields ---
    'Name': 'Nome',
    'Location': 'Localização',
    'Origin': 'Origem',
    'Altitude': 'Altitude',
    'Process': 'Processo',
    'Roast level': 'Nível de torra',
    'Roast': 'Torra',
    'Varietal': 'Variedade',
    'Tasting notes': 'Notas sensoriais',
    'Type': 'Tipo',
    'Setting unit': 'Unidade de ajuste',
    'Notes': 'Notas',
    'Typical ratio': 'Proporção típica',
    'Author': 'Autor',
    'Description': 'Descrição',
    'optional': 'opcional',
    'City, country': 'Cidade, país',
    'Region, country': 'Região, país',
    'Washed / Natural / Honey': 'Lavado / Natural / Cereja descascado',
    'Light / Medium / Dark': 'Clara / Média / Escura',
    'Peach, bergamot, jasmine': 'Pêssego, bergamota, jasmim',
    'Start typing — reuses a roaster or creates it': 'Comece a digitar — reutiliza uma torrefação ou cria uma',
    'Hand grinder / Electric': 'Manual / Elétrico',
    'clicks, numbers, marks': 'cliques, números, marcas',
    'Burr type, reference settings…': 'Tipo de mó, ajustes de referência…',
    'Pour over / Immersion / Pressure': 'Coado / Imersão / Pressão',
    'Filter, kettle, gear…': 'Filtro, chaleira, equipamento…',
    'Who devised it': 'Quem criou',
    'What this recipe is going for': 'O que esta receita busca',
    // --- recipe detail ---
    'Roastery': 'Torrefadora',
    'Grind size': 'Moagem',
    'Method': 'Método',
    'Dose': 'Dose',
    'Water': 'Água',
    'Start timer': 'Iniciar cronômetro',
    'Favourite': 'Favoritar',
    'Favourited': 'Favoritada',
    'Edit': 'Editar',
    'More actions': 'Mais ações',
    'Duplicate': 'Duplicar',
    'Delete recipe': 'Excluir receita',
    'Delete': 'Excluir',
    // --- forms ---
    'New recipe': 'Nova receita',
    'Edit recipe': 'Editar receita',
    'Save changes': 'Salvar alterações',
    // --- forms and scanning ---
    'Recipes': 'Receitas',
    'Cancel': 'Cancelar',
    'Done': 'Concluído',
    'Save recipe': 'Salvar receita',
    'Nothing here yet': 'Nada aqui ainda',
    'Scan label': 'Escanear rótulo',
    'Try again': 'Tentar de novo',
    'Fill the frame with the label itself, not the whole bag — the panel listing origin, process and notes. Small print needs a close, straight, evenly lit shot. Nothing leaves your device.': 'Enquadre apenas o rótulo com a área com origem, processo e notas, não a embalagem inteira. Letras pequenas exigem uma foto próxima, reta e bem iluminada. A imagem não sai do seu aparelho.',
    'Everything it read': 'Tudo o que foi lido',
    'Fill fields': 'Preencher campos',
    'Brew parameters': 'Parâmetros do preparo',
    'Coffee dose (g)': 'Dose de café (g)',
    'Water (g)': 'Água (g)',
    'Temperature (°C)': 'Temperatura (°C)',
    'Total brew time': 'Tempo total de preparo',
    'Ratio': 'Proporção',
    'Pouring steps': 'Etapas de despejo',
    'Personal notes': 'Anotações pessoais',
    'Finishing touches': 'Toques finais',
    'Custom title (optional)': 'Título personalizado (opcional)',
    'Cup score': 'Nota da xícara',
    // --- timer, brewing and steps ---
    'Sign in to see your recipes — synced across every device.': 'Entre para ver suas receitas — sincronizadas em todos os aparelhos.',
    'Continue with Google': 'Continuar com o Google',
    'of': 'de',
    'Step': 'Etapa',
    'Next': 'Próxima',
    'Last step': 'Última etapa',
    'Left in this step': 'Restante nesta etapa',
    'Water poured': 'Água despejada',
    'Shot': 'Extração',
    'Brewing your library…': 'Preparando sua biblioteca…',
    'Enjoy your cup': 'Aproveite seu café',
    'Rate this cup': 'Avalie esta xícara',
    'poured': 'despejados',
    'Choose a type': 'Escolha um tipo',
    'Choose a type first.': 'Escolha um tipo primeiro.',
    'learned from your coffees': 'aprendido dos seus cafés',
    'where {roaster} prints it': 'onde a {roaster} costuma imprimir',
    'a recognised place': 'um local reconhecido',
    'Frame the label': 'Enquadre o rótulo',
    'Drag the frame around the label — the panel with origin, process and notes. Drag a corner to resize it.': 'Arraste a moldura em volta do rótulo — o painel com origem, processo e notas. Arraste um canto para redimensionar.',
    'Whole photo': 'Foto inteira',
    'Read this part': 'Ler esta parte',
    'close to a roaster in your library': 'parecido com uma torrefação da sua biblioteca',
    'spelling corrected to a known name': 'grafia corrigida para um nome conhecido',
    'you already have “{name}”': 'você já tem “{name}”',
    'picked from what it read': 'escolhido do que foi lido',
    'Pick text, or type it': 'Escolha do texto, ou digite',
    'Pick text': 'Escolher do texto',
    'Tap what belongs in {field}:': 'Toque no que vai em {field}:',
    'replaces “{v}”': 'substitui “{v}”',
    'Water per gram of coffee': 'Água por grama de café',
    'The ratio needs a number of grams of water, like 16.': 'A proporção precisa de um número de gramas de água, como 16.',
    'Add your first brew — the coffee, the gear and how you pour it. The cup is waiting.': 'Adicione seu primeiro preparo — o café, o equipamento e como você despeja. A xícara está esperando.',
    'Import a library': 'Importar uma biblioteca',
    'Nothing in the cup': 'Nada na xícara',
    '1 filter': '1 filtro',
    '{n} filters': '{n} filtros',
    'and': 'e',
    'No recipe matches {what}. Clear the filters to see all {n}.': 'Nenhuma receita corresponde a {what}. Limpe os filtros para ver todas as {n}.',
    'Edit filters': 'Editar filtros',
    'Give a brew a cup score and it takes its place here. Two or three show which bags to buy again.': 'Dê uma nota a um preparo e ele ganha seu lugar aqui. Duas ou três já mostram quais pacotes vale comprar de novo.',
    'No roasters yet': 'Nenhuma torrefação ainda',
    'Add the roasters you buy from. Each coffee points to one, so a roaster’s whole shelf stays together.': 'Adicione as torrefações de onde você compra. Cada café aponta para uma, e a prateleira inteira de cada torrefação fica junta.',
    'No coffees yet': 'Nenhum café ainda',
    'Add a bag and every recipe can say which coffee was in the cup.': 'Adicione um pacote e cada receita pode dizer qual café estava na xícara.',
    'No grinders yet': 'Nenhum moedor ainda',
    'Add the grinder you use, so each recipe can say where to set it.': 'Adicione o moedor que você usa, para cada receita dizer onde ajustá-lo.',
    'No methods yet': 'Nenhum método ainda',
    'Add your dripper, press or pot. Its type picks the drawing the timer brews with.': 'Adicione seu coador, prensa ou cafeteira. O tipo escolhe o desenho que o timer usa no preparo.',
    'No recipe styles yet': 'Nenhum estilo de receita ainda',
    'Write a pour schedule once — times and water — and every recipe on it follows.': 'Escreva um cronograma de despejos uma vez — tempos e água — e toda receita nele o segue.',
    'Scan a bag’s label': 'Escanear o rótulo do pacote',
    'This recipe isn’t here': 'Esta receita não está aqui',
    'Only the ring is left. It may have been deleted, or the link came from another library.': 'Só sobrou a marca da xícara. Ela pode ter sido excluída, ou o link veio de outra biblioteca.',
    'Back to recipes': 'Voltar às receitas',
    'Water added at step': 'Água adicionada na etapa',
    'Every recipe on this style follows these steps, so you only write them once. Give each pour the water it adds — recipes scale the pours to their own water.': 'Toda receita deste estilo segue estas etapas, então você só as escreve uma vez. Informe a água que cada despejo adiciona — as receitas ajustam os despejos à própria água.',
    'Step {n} needs a time, like 0:45.': 'A etapa {n} precisa de um tempo, como 0:45.',
    'Step times have to run forward — check step {n}.': 'Os tempos das etapas precisam avançar — confira a etapa {n}.',
    'Step {n} needs a description.': 'A etapa {n} precisa de uma descrição.',
    'Step {n}: water has to be grams, like 50.': 'Etapa {n}: a água precisa ser em gramas, como 50.',
    'Add the water each pour adds (g), so the timer can follow along.': 'Informe a água de cada despejo (g), para o timer acompanhar.',
    'Dose, water and temperature have to be numbers.': 'Dose, água e temperatura precisam ser números.',
    'Write the brew time as minutes:seconds, like 3:30.': 'Escreva o tempo como minutos:segundos, como 3:30.',
    'Add the coffee dose.': 'Informe a dose de café.',
    'Add the water.': 'Informe a água.',
    'The pours add up to {a} g, but the water is {b} g — make them match.': 'Os despejos somam {a} g, mas a água é {b} g — deixe os dois iguais.',
    'Add the shot time.': 'Informe o tempo de extração.',
    'Add the total brew time, or pick a recipe style with steps.': 'Informe o tempo total de preparo, ou escolha um estilo de receita com etapas.',
    'Pick a recipe style with pouring steps, so the timer can follow along.': 'Escolha um estilo de receita com etapas de despejo, para o timer acompanhar.',
    'You already have one called “{name}”.': 'Você já tem um chamado “{name}”.',
    '1 recipe uses “{name}” — move it to another one first.': '1 receita usa “{name}” — mude-a para outro primeiro.',
    '{n} recipes use “{name}” — move them to another one first.': '{n} receitas usam “{name}” — mude-as para outro primeiro.',
    'They keep their steps as their own.': 'Elas mantêm as etapas como próprias.',
    'They keep their grind size, with no grinder set.': 'Elas mantêm a moagem, sem moedor definido.',
    'They stay, with no roaster set.': 'Eles continuam, sem torrefação definida.',
    'Not set': 'Não definido',
    'Moka pot': 'Moka',
    'Cold brew': 'Cold brew',
    'Coffee steeping in the press': 'Café em infusão na prensa',
    'Moka pot brewing on the stove': 'Moka preparando no fogão',
    'Brew on the stove; take it off at the first gurgle.': 'Prepare no fogão; tire ao primeiro borbulhar.',
    'Let it steep.': 'Deixe em infusão.',
    'Brew.': 'Prepare.',
    'AeroPress brewing into the mug': 'AeroPress preparando na caneca',
    'in the basket': 'no porta-filtro',
    'Stop the shot': 'Parar a extração',
    'Espresso pouring into the cup': 'Espresso caindo na xícara',
    'Your coffee · every device': 'Seu café · todo dispositivo',
    'Contents': 'Conteúdo',
    'Pours': 'Despejos',
    'Timed': 'Cronometrados',
    'Scales': 'Ajustável',
    'Sync': 'Sincronia',
    'Live': 'Ao vivo',
    'Your best cup': 'Seu melhor café',
    'Rank by': 'Classificar por',
    'rating': 'avaliação',
    'ratings': 'avaliações',
    'avg': 'média',
    'Waiting for a score': 'Aguardando nota',
    'Scores are weighted by how many ratings stand behind them; the plain average shows when it differs.': 'As notas pesam pelo número de avaliações; a média simples aparece quando é diferente.',
    'Give a brew a cup score and it joins the ranking. Two or three is enough to see which bags are worth buying again.': 'Dê uma nota a um preparo e ele entra no ranking. Duas ou três bastam para ver quais pacotes valem a recompra.',
    'Wait': 'Aguarde',
    'next pour in': 'próximo despejo em',
    'Water in the cone': 'Água no filtro',
    'left': 'restantes',
    'target': 'meta',
    'Add': 'Adicione',
    'up to': 'até',
    'Add {g} grams': 'Adicione {g} gramas',
    'over {s} seconds': 'em {s} segundos',
    'up to {g} grams': 'até {g} gramas',
    'Close': 'Fechar',
    'Restart': 'Recomeçar',
    'Skip to next step': 'Pular para a próxima etapa',
    'Mute step cues': 'Silenciar avisos',
    'Unmute step cues': 'Ativar avisos',
    'Start brewing': 'Iniciar preparo',
    'Resume': 'Retomar',
    'Pause': 'Pausar',
    'Brew again': 'Preparar de novo',
    'Select a coffee…': 'Selecione um café…',
    'Select a method…': 'Selecione um método…',
    'Select a grinder…': 'Selecione um moedor…',
    'Select a style…': 'Selecione um estilo…',
    'e.g. 75 clicks': 'ex.: 75 cliques',
    'What to do at this point': 'O que fazer neste momento',
    'Add step': 'Adicionar etapa',
    'This recipe style has no built-in formula — write the steps by hand.': 'Este estilo de receita não tem fórmula própria — escreva as etapas à mão.',
    'Pouring steps always follow the chosen recipe style. Add a style to build your own step-by-step schedule.': 'As etapas de despejo sempre seguem o estilo de receita escolhido. Adicione um estilo para montar seu próprio cronograma.',
    // --- built-in pouring steps (data, but ours) ---
    'Preparing the photo…': 'Preparando a foto…',
    'Loading the reader…': 'Carregando o leitor…',
    'Reading the label…': 'Lendo o rótulo…',
    'Couldn’t read any text. Try filling the frame with the label, in even light.': 'Não foi possível ler nenhum texto. Tente enquadrar o rótulo com luz uniforme.',
    'Couldn’t load the text reader — check your connection and try again.': 'Não foi possível carregar o leitor de texto — verifique sua conexão e tente de novo.',
    'That file didn’t open as an image.': 'Esse arquivo não abriu como imagem.',
    'Something went wrong reading that photo.': 'Algo deu errado ao ler essa foto.',
    'What the label says': 'O que diz o rótulo',
    'reads as a town and state': 'parece uma cidade e estado',
    // --- detail page ---
    'Temperature': 'Temperatura',
    'Brew time': 'Tempo de preparo',
    'Grind': 'Moagem',
    'Details': 'Detalhes',
    'About this style': 'Sobre este estilo',
    'ratio': 'proporção',
    // --- remaining interface ---
    'Action': 'Ação',
    'Time': 'Tempo',
    'Brewing steps': 'Etapas do preparo',
    'Recipe not found': 'Receita não encontrada',
    'It may have been deleted.': 'Ela pode ter sido excluída.',
    'This cannot be undone — export a backup first if unsure.': 'Isso não pode ser desfeito — exporte um backup antes, se tiver dúvida.',
    'All roasters': 'Todas as torrefações',
    // --- built-in pouring steps ---
    'Bloom — pour the first fifth of the water.': 'Pré-infusão — despeje o primeiro quinto da água.',
    'Flip the AeroPress upside down, seat the plunger a few rings in, then add the coffee.': 'Vire a AeroPress de cabeça para baixo, encaixe o êmbolo alguns aneis e adicione o café.',
    'Pour in all the water and stir well to saturate every ground.': 'Despeje toda a água e mexa bem para saturar todo o pó.',
    'Wet the filter, screw on the cap, then let it steep undisturbed.': 'Molhe o filtro, rosqueie a tampa e deixe em infusão sem mexer.',
    'Flip upright onto your mug.': 'Vire de volta sobre a sua xícara.',
    'Bloom to 60 g — three times the dose. Swirl gently to wet every ground.': 'Pré-infusão até 60 g — três vezes a dose. Gire suavemente para molhar todo o pó.',
    'Pour to 100 g total in a slow, steady circle.': 'Despeje até 100 g no total em círculos lentos e constantes.',
    'Pour to 200 g total.': 'Despeje até 200 g no total.',
    'Pour to 300 g total, or your target weight.': 'Despeje até 300 g no total, ou o seu peso alvo.',
    'Let it draw down — aim to finish around 3:00.': 'Deixe escoar — busque terminar por volta de 3:00.',
    'Pour the second fifth.': 'Despeje o segundo quinto.',
    'Pour the third fifth.': 'Despeje o terceiro quinto.',
    'Pour the fourth fifth.': 'Despeje o quarto quinto.',
    'Pour the final fifth, then let it draw down — no stirring needed.': 'Despeje o último quinto e deixe escoar — não precisa mexer.',
    'Pour 1 — the first 40% shapes the flavour balance.': 'Despejo 1 — os primeiros 40% definem o equilíbrio de sabor.',
    'Pour 2 — completes the first 40%.': 'Despejo 2 — completa os primeiros 40%.',
    'Pour {n} — the last 60% builds strength.': 'Despejo {n} — os últimos 60% constroem a intensidade.',
    'Add the coffee, then pour all the water in one go.': 'Adicione o café e despeje toda a água de uma vez.',
    'Insert the plunger just enough to seal, then leave it alone.': 'Encaixe o êmbolo só o suficiente para vedar e deixe quieto.',
    'Swirl gently with the plunger in place, then wait 30 seconds.': 'Gire suavemente com o êmbolo no lugar e espere 30 segundos.',
    'Press slowly and evenly — about 30 seconds.': 'Pressione devagar e por igual — cerca de 30 segundos.',
    'Pull the shot.': 'Extraia o shot.',
    'Get set up.': 'Prepare tudo.',
    // --- built-in style descriptions ---
    'Ultimate V60 technique — bloom, two pours, swirl, even drawdown.': 'Técnica definitiva do V60 — pré-infusão, dois despejos, giro e escoamento uniforme.',
    '4:6 method. A smaller first pour pushes the cup toward sweetness.': 'Método 4:6. Um primeiro despejo menor leva a xícara para a doçura.',
    '4:6 method. A larger first pour brings out acidity and brightness.': 'Método 4:6. Um primeiro despejo maior realça a acidez e o brilho.',
    '4:6 method. Balanced first 40%, then the remaining 60% split into three pours for a stronger cup.': 'Método 4:6. Primeiros 40% equilibrados, e os 60% restantes divididos em três despejos para uma xícara mais intensa.',
    'A pressure shot rather than a pour: dial in with dose, grind and shot time instead of a pour schedule.': 'Um shot sob pressão, não um coado: ajuste por dose, moagem e tempo de extração em vez de um cronograma de despejos.',
    // --- built-in method and grinder types ---
    'Pour over': 'Coado',
    'Immersion': 'Imersão',
    'Pressure': 'Pressão',
    'Stovetop': 'Fogão',
    'Drip filter': 'Filtro de gotejamento',
    'Hand grinder': 'Moedor manual',
    'Electric grinder': 'Moedor elétrico',
    'in': 'em',
    'Espresso is dialled in by dose, grind and shot time rather than a pour schedule — the numbers above are the recipe.': 'O espresso é ajustado pela dose, moagem e tempo de extração, não por um cronograma de despejos — os números acima são a receita.',
    'This method': 'Este método',
    'doesn’t use a pour schedule — nothing to show here.': 'não usa cronograma de despejos — nada a mostrar aqui.',
    'Defaults to the coffee name': 'Usa o nome do café por padrão',
    'Brewed upside down, so the coffee steeps in full contact with the water instead of draining early — that buys a longer, more even extraction before you flip and press. A 1:15 ratio is a solid starting point; scale to taste.': 'Preparado de cabeça para baixo, para que o café fique em contato total com a água em vez de escoar cedo demais — isso garante uma extração mais longa e uniforme antes de virar e prensar. Uma proporção de 1:15 é um bom ponto de partida; ajuste ao seu gosto.',
    'Catch-all pour over that suits any dripper and any roast. Level the bed before blooming, and pour slowly — aggressive pours over-agitate the grounds and push the cup bitter. Water 100°C for light roasts, 92°C medium, 85°C dark.': 'Coado versátil que serve a qualquer suporte e qualquer torra. Nivele o leito antes da pré-infusão e despeje devagar — despejos agressivos agitam demais o pó e deixam a xícara amarga. Água a 100°C para torras claras, 92°C médias, 85°C escuras.',
    'nothing matches — try clearing a filter': 'nada corresponde — tente limpar um filtro',
    'Ultimate AeroPress technique — all the water at once, a long steep, a swirl, then a gentle press. His published figures are 11 g to 200 g of water just off the boil; the schedule scales to whatever dose and water the recipe carries.': 'Técnica definitiva da AeroPress — toda a água de uma vez, uma infusão longa, um giro e uma prensagem suave. Os números publicados por ele são 11 g para 200 g de água logo abaixo da fervura; o cronograma se ajusta à dose e à água da receita.',
    // --- messages ---
    'Recipe saved.': 'Receita salva.',
    'Recipe deleted.': 'Receita excluída.',
    'Undo': 'Desfazer',
    'Duplicated — edit away.': 'Duplicada — pode editar.',
    'Pick a coffee first.': 'Escolha um café primeiro.',
    'Pick a brewing method.': 'Escolha um método de preparo.',
    'Give it a name first.': 'Dê um nome primeiro.',
    'Add a brew time or pouring steps first.': 'Adicione um tempo de preparo ou etapas de despejo primeiro.',
    'Add a coffee first — then the recipe.': 'Adicione um café primeiro — depois a receita.',
    'Could not sync — check your connection.': 'Não foi possível sincronizar — verifique sua conexão.',
    'Exported.': 'Exportado.',
    'Library imported.': 'Biblioteca importada.',
    'Library reset.': 'Biblioteca redefinida.',
    'That file does not look like a Brew Library export.': 'Esse arquivo não parece ser uma exportação do Brew Library.',
    'Could not sign in': 'Não foi possível entrar',
    'Your browser blocked the sign-in popup — allow popups for this site and try again.': 'Seu navegador bloqueou a janela de login — permita pop-ups neste site e tente novamente.',
    'Can’t connect': 'Sem conexão',
    'Still brewing': 'Preparo em andamento',
    'Your timer is running. Leaving now will stop it and you’ll need to start over.': 'O timer está rodando. Sair agora vai pará-lo e você terá que recomeçar.',
    'Delete “{name}”?': 'Excluir “{name}”?',
    'It is used by {n} {what}.': 'Usado por {n} {what}.',
    'Replace your library': 'Substituir sua biblioteca',
    'Replace your current library — {a} — with the imported file ({b})?': 'Substituir sua biblioteca atual — {a} — pelo arquivo importado ({b})?',
    'Replace library': 'Substituir biblioteca',
    'Reset the library': 'Redefinir a biblioteca',
    'Reset the library back to the starter data?': 'Redefinir a biblioteca para os dados iniciais?',
    'Every recipe and coffee you added will be deleted — including {n} you currently have.': 'Todas as receitas e cafés que você adicionou serão excluídos — incluindo {n} que você tem agora.',
    'Every recipe and coffee you added will be deleted.': 'Todas as receitas e cafés que você adicionou serão excluídos.',
    'Reset library': 'Redefinir biblioteca',
    // --- admin dashboard ---
    'None in this period.': 'Nada neste período.',
    '1 account': '1 conta',
    '{n} with a join date': '{n} com data de entrada',
    'Account not found': 'Conta não encontrada',
    'Accounts': 'Contas',
    'Active': 'Ativo',
    'Active days': 'Dias ativos',
    'Active users': 'Usuários ativos',
    'Added by them': 'Adicionados pela pessoa',
    'Added by users': 'Adicionados pelos usuários',
    'Admin': 'Administração',
    'Admin dashboard': 'Painel de administração',
    'All accounts': 'Todas as contas',
    'All time': 'Todo o período',
    'Averages are over the {n} accounts with anything in their library.': 'Médias calculadas sobre as {n} contas com algo na biblioteca.',
    'Back to the app': 'Voltar ao app',
    'Brewing equipment': 'Equipamentos de preparo',
    'Brewing methods': 'Métodos de preparo',
    'Brewing methods in use': 'Métodos em uso',
    'Coffee and brewing': 'Café e preparo',
    'Coffees and roasters added': 'Cafés e torrefações adicionados',
    'Coffees and roasters carry a date from the dashboard’s launch on — earlier ones aren’t counted here.': 'Cafés e torrefações têm data a partir do lançamento do painel — os anteriores não entram aqui.',
    'Coffees per roaster': 'Cafés por torrefação',
    'Coffees per user': 'Cafés por usuário',
    'Content': 'Conteúdo',
    'Counted from the days each account opened the app — kept for 120 days, recorded from the dashboard’s launch on.': 'Contado pelos dias em que cada conta abriu o app — guardados por 120 dias, a partir do lançamento do painel.',
    'Dashboard': 'Painel',
    'Date range': 'Período',
    'Different roasters': 'Torrefações diferentes',
    'Engagement': 'Engajamento',
    'Equipment added by users': 'Equipamentos adicionados',
    'Grinders added by users': 'Moedores adicionados',
    'Grinders and equipment': 'Moedores e equipamentos',
    'Grinders per user': 'Moedores por usuário',
    'In this period': 'Neste período',
    'It may have been removed.': 'Ela pode ter sido removida.',
    'Joined': 'Entrou',
    'Last 12 months': 'Últimos 12 meses',
    'Last 120 days': 'Últimos 120 dias',
    'Last 30 days': 'Últimos 30 dias',
    'Last 7 days': 'Últimos 7 dias',
    'Last 90 days': 'Últimos 90 dias',
    'Last active': 'Última atividade',
    'Latest recipes': 'Receitas recentes',
    'Live, read-only. Built-in equipment every library starts with is left out of the counts.': 'Ao vivo, somente leitura. Os equipamentos que toda biblioteca já traz ficam fora das contagens.',
    'Loading data…': 'Carregando dados…',
    'Most active users': 'Usuários mais ativos',
    'Most coffees': 'Mais cafés',
    'Most items': 'Mais itens',
    'Most popular brewing methods': 'Métodos de preparo mais usados',
    'Most recipes': 'Mais receitas',
    'Most registered roasters': 'Torrefações mais cadastradas',
    'Most used brewing equipment': 'Equipamentos mais usados',
    'Most used grinders': 'Moedores mais usados',
    'New accounts': 'Novas contas',
    'New this month': 'Novas este mês',
    'New this week': 'Novas esta semana',
    'New today': 'Novas hoje',
    'Newest': 'Mais recentes',
    'No accounts match.': 'Nenhuma conta encontrada.',
    'No recipes in this period.': 'Nenhuma receita neste período.',
    'No recipes yet.': 'Nenhuma receita ainda.',
    'Not available': 'Indisponível',
    'Nothing recorded yet.': 'Nada registrado ainda.',
    'Origins': 'Origens',
    'Overview': 'Visão geral',
    'Processes': 'Processos',
    'Recently created': 'Criadas recentemente',
    'Recipes created': 'Receitas criadas',
    'Recipes per user': 'Receitas por usuário',
    'Registered coffees': 'Cafés cadastrados',
    'Registered roasters': 'Torrefações cadastradas',
    'Roasters per user': 'Torrefações por usuário',
    'Same name counted once': 'Mesmo nome conta uma vez',
    'Search name or email': 'Buscar nome ou e-mail',
    'Showing the first {n} — search to narrow it down.': 'Mostrando as primeiras {n} — busque para filtrar.',
    'Since Monday': 'Desde segunda',
    'Since the 1st': 'Desde o dia 1',
    'Sort': 'Ordenar',
    'This area is only for the app’s administrators.': 'Esta área é só para os administradores do app.',
    'Total accounts': 'Total de contas',
    'Total recipes': 'Total de receitas',
    'Users': 'Usuários',
    'Varieties': 'Variedades',
    'Week of': 'Semana de',
    'With a process': 'Com processo',
    'With a variety': 'Com variedade',
    'With an origin': 'Com origem',
    'accounts': 'contas',
    'active': 'ativos',
    'total': 'total',
    '{n} accounts': '{n} contas',
    '{n} in this period': '{n} neste período',
    '{n} not seen since the dashboard shipped': '{n} sem acesso desde o lançamento do painel',
    '“Most used” counts every recipe that names the grinder or equipment, built-in ones included.': '“Mais usados” conta toda receita que cita o moedor ou equipamento, incluindo os que já vêm no app.',
    'No access': 'Sem acesso',
    'Couldn’t load the data': 'Não foi possível carregar os dados',
    'The server didn’t confirm this account as an administrator.': 'O servidor não confirmou esta conta como administradora.',
    'Check the connection and try again.': 'Verifique a conexão e tente de novo.',
    'Leave anyway': 'Sair mesmo assim',
    'Brew complete.': 'Preparo concluído.',
  }
};

/* index.html ships English. Anything marked data-i18n is translated once
   the language is known, and again whenever it changes. The original text
   is kept on the node so switching back is a lookup, not a reversal. */
function translateMarkup() {
  var nodes = document.querySelectorAll('[data-i18n]');
  [].forEach.call(nodes, function (el) {
    if (!el.hasAttribute('data-i18n-src')) el.setAttribute('data-i18n-src', el.textContent);
    el.textContent = t(el.getAttribute('data-i18n-src'));
  });
  [].forEach.call(document.querySelectorAll('[data-i18n-aria]'), function (el) {
    if (!el.hasAttribute('data-i18n-aria-src')) el.setAttribute('data-i18n-aria-src', el.getAttribute('aria-label'));
    el.setAttribute('aria-label', t(el.getAttribute('data-i18n-aria-src')));
  });
  // The chosen language is ticked in the menu.
  [].forEach.call(document.querySelectorAll('[data-action="set-lang"]'), function (el) {
    el.classList.toggle('on', el.getAttribute('data-lang') === langChoice);
  });
}

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function mmss(sec) {
  var m = Math.floor(sec / 60), s = sec % 60;
  return m + ':' + (s < 10 ? '0' : '') + s;
}
function normTime(v) {
  v = String(v || '').trim();
  if (!v) return '';
  if (/^\d+$/.test(v)) return mmss(parseInt(v, 10));
  return v;
}
function ratio(dose, water) {
  dose = Number(dose); water = Number(water);
  if (!dose || !water) return '—';
  var r = water / dose;
  return '1:' + (r >= 10 ? r.toFixed(1) : r.toFixed(2)).replace(/\.0+$/, '');
}
function num(v, unit) {
  if (v === '' || v == null || isNaN(Number(v))) return '—';
  return String(Number(v)) + (unit || '');
}
function titleOf(r) {
  if (r.name) return r.name;
  var c = findIn('coffee', r.coffeeId);
  return c ? c.name : 'Untitled recipe';
}
/* One short sentence at the foot of the screen. With an action (Undo) it
   carries a button and stays a little longer, long enough to reach it. */
function toast(msg, action) {
  var el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.toggle('has-action', !!action);
  if (action) {
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'toast-action';
    b.textContent = action.label;
    b.addEventListener('click', function () {
      el.hidden = true;
      clearTimeout(toast._t);
      action.run();
    });
    el.appendChild(b);
  }
  el.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(function () { el.hidden = true; }, action ? 6000 : 2600);
}
// Cupform v3 marks a favourite with a bookmark, not a star — the star is
// reserved for nothing, and beans do the rating. bookmark-check is the
// filled/on state, plain bookmark the off state.
function iconStar(filled) {
  return '<svg viewBox="0 0 24 24" class="' + (filled ? '' : 'off') + '">' +
    '<path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/>' +
    (filled ? '<path d="M9 10l2 2 4-4"/>' : '') +
  '</svg>';
}
// Cupform rates in beans, not stars — the 1–5 cup score uses this glyph
// (rating only; the Favourite bookmark stays a star, a separate concept).
function iconBean(filled) {
  return '<svg viewBox="0 0 24 24" class="' + (filled ? 'on' : 'off') + '">' +
    '<ellipse cx="12" cy="12" rx="6.4" ry="9" transform="rotate(38 12 12)"/>' +
    '<path class="crease" d="M8.2 15.8C10 13 14 11 15.8 8.2"/>' +
  '</svg>';
}
function stars(n) {
  var out = '<span class="stars">', i;
  for (i = 1; i <= 5; i++) out += iconBean(i <= (n || 0));
  return out + '</span>';
}
/* Lucide geometry (24px grid, 2px stroke, round caps) — v3's icon system.
   Inlined rather than pulled from the lucide-static CDN so the app keeps
   its zero-dependency, zero-request-beyond-fonts shape; swap these paths
   if a real icon set ever arrives. Glyph names match Lucide's own. */
var ICON = {
  edit: '<svg viewBox="0 0 24 24" class="ico"><path d="M17 3a2.85 2.85 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5z"/><path d="M15 5l4 4"/></svg>',
  copy: '<svg viewBox="0 0 24 24" class="ico"><rect x="8" y="8" width="14" height="14" rx="2"/><path d="M4 16a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2"/></svg>',
  download: '<svg viewBox="0 0 24 24" class="ico"><path d="M12 4v11M8 11l4 4 4-4M5 20h14"/></svg>',
  upload: '<svg viewBox="0 0 24 24" class="ico"><path d="M12 15V4M8 8l4-4 4 4M5 20h14"/></svg>',
  signout: '<svg viewBox="0 0 24 24" class="ico"><path d="M14 4h4a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-4M10 8l-4 4 4 4M6 12h9"/></svg>',
  trash: '<svg viewBox="0 0 24 24" class="ico"><path d="M3 6h18M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg>',
  plus: '<svg viewBox="0 0 24 24" class="ico"><path d="M12 5v14M5 12h14"/></svg>',
  drop: '<svg viewBox="0 0 24 24" class="ico"><path d="M12 3.5c3.5 4.2 6 7.6 6 10.6a6 6 0 0 1-12 0c0-3 2.5-6.4 6-10.6z"/></svg>',
  cup: '<svg viewBox="0 0 24 24" class="cup"><path d="M5 9h12v4a6 6 0 0 1-6 6h0a6 6 0 0 1-6-6z"/><path d="M17 10h1.5a2.5 2.5 0 0 1 0 5H16"/></svg>',
  stop: '<svg viewBox="0 0 24 24" class="ico ico-fill"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>',
  minus: '<svg viewBox="0 0 24 24" class="ico"><path d="M5 12h14"/></svg>',
  close: '<svg viewBox="0 0 24 24" class="ico"><path d="M18 6 6 18M6 6l12 12"/></svg>',
  back: '<svg viewBox="0 0 24 24" class="ico"><path d="M15 18l-6-6 6-6"/></svg>',
  search: '<svg viewBox="0 0 24 24" class="ico"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>',
  // bookmark — the favourite mark in v3.
  star: '<svg viewBox="0 0 24 24" class="ico"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>',
  // The rating mark is deliberately not an icon: a drawn bean with a
  // centre crease, so it can fill.
  bean: '<svg viewBox="0 0 24 24" class="bean"><g transform="rotate(-28 12 12)">' +
    '<ellipse cx="12" cy="12" rx="6.4" ry="9.4"/><path d="M12 4.4c-2 2.5-2 5 0 7.6s2 5.1 0 7.6"/></g></svg>',
  // Solid: a hollow triangle reads as a shape, a filled one as "press me".
  play: '<svg viewBox="0 0 24 24" class="ico ico-fill"><path d="M6 3l14 9-14 9z"/></svg>',
  pause: '<svg viewBox="0 0 24 24" class="ico"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>',
  replay: '<svg viewBox="0 0 24 24" class="ico"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>',
  skip: '<svg viewBox="0 0 24 24" class="ico"><path d="M5 4l10 8-10 8zM19 5v14"/></svg>',
  arrowDown: '<svg viewBox="0 0 24 24" class="ico"><path d="M12 5v14M19 12l-7 7-7-7"/></svg>',
  timer: '<svg viewBox="0 0 24 24" class="ico"><path d="M10 2h4M12 14l3-3"/><circle cx="12" cy="14" r="8"/></svg>',
  // sliders-horizontal — v3's own glyph for a filter/options toggle.
  sliders: '<svg viewBox="0 0 24 24" class="ico"><path d="M21 4H14M10 4H3M21 12h-9M8 12H3M21 20h-5M12 20H3"/>' +
    '<circle cx="12" cy="4" r="2"/><circle cx="8" cy="12" r="2"/><circle cx="16" cy="20" r="2"/></svg>',
  chevUp: '<svg viewBox="0 0 24 24" class="ico"><path d="M18 15l-6-6-6 6"/></svg>',
  chevDown: '<svg viewBox="0 0 24 24" class="ico"><path d="M6 9l6 6 6-6"/></svg>',
  chevRight: '<svg viewBox="0 0 24 24" class="ico"><path d="M9 6l6 6-6 6"/></svg>',
  chart: '<svg viewBox="0 0 24 24" class="ico"><path d="M4 20h16M7 16v-5M12 16V6M17 16v-8"/></svg>',
  soundOn: '<svg viewBox="0 0 24 24" class="ico"><path d="M11 5L6 9H2v6h4l5 4z"/>' +
    '<path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M18.8 5.2a9 9 0 0 1 0 13.6"/></svg>',
  soundOff: '<svg viewBox="0 0 24 24" class="ico"><path d="M11 5L6 9H2v6h4l5 4z"/>' +
    '<path d="M22 9l-6 6M16 9l6 6"/></svg>',
  more: '<svg viewBox="0 0 24 24" class="ico ico-fill"><circle cx="5" cy="12" r="1.6"/>' +
    '<circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/></svg>',
  check: '<svg viewBox="0 0 24 24" class="ico"><path d="M20 6L9 17l-5-5"/></svg>',
  alert: '<svg viewBox="0 0 24 24" class="ico" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 8v5M12 16h.01"/></svg>',
  // Lucide coffee / store / cog / filter / book-open — the lead glyph in
  // each filter's combobox names what that field searches, rather than
  // repeating the magnifier five times across one bar.
  coffee: '<svg viewBox="0 0 24 24" class="ico"><path d="M6 2v2M10 2v2M14 2v2"/>' +
    '<path d="M16 8a1 1 0 0 1 1 1v8a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4V9a1 1 0 0 1 1-1h14a4 4 0 1 1 0 8h-1"/></svg>',
  store: '<svg viewBox="0 0 24 24" class="ico"><path d="m2 7 4.4-4.4A2 2 0 0 1 7.8 2h8.4a2 2 0 0 1 1.4.6L22 7"/>' +
    '<path d="M2 7h20"/><path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"/>' +
    '<path d="M15 22v-4a2 2 0 0 0-2-2h-2a2 2 0 0 0-2 2v4"/></svg>',
  // A hand grinder, drawn from its one unmistakable feature: the crank on
  // top. Every grinder in this library but the Oster is a hand grinder.
  // Earlier attempts failed for want of a silhouette — a burr disc reads
  // as a CD, a cog turns to mush at 17px, a hopper reads as a trash can,
  // and a funnel would collide with Method's own glyph. Body plus catch-cup
  // seam plus crank survives the size and looks like nothing else here.
  grinder: '<svg viewBox="0 0 24 24" class="ico"><path d="M12 8.5V5h6"/><path d="M18 5v3"/>' +
    '<rect x="6.5" y="8.5" width="11" height="12.5" rx="2.5"/>' +
    '<path d="M6.5 15.5h11"/></svg>',
  filter: '<svg viewBox="0 0 24 24" class="ico"><path d="M22 3H2l8 9.5V19l4 2v-8.5L22 3z"/></svg>',
  book: '<svg viewBox="0 0 24 24" class="ico"><path d="M12 7v14"/>' +
    '<path d="M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z"/></svg>',
  camera: '<svg viewBox="0 0 24 24" class="ico"><path d="M3 8.7A1.7 1.7 0 0 1 4.7 7h2a1 1 0 0 0 .83-.45l.94-1.4A1 1 0 0 1 9.3 4.7h5.4a1 1 0 0 1 .83.45l.94 1.4A1 1 0 0 0 17.3 7h2A1.7 1.7 0 0 1 21 8.7v8.6a1.7 1.7 0 0 1-1.7 1.7H4.7A1.7 1.7 0 0 1 3 17.3z"/>' +
    '<circle cx="12" cy="13" r="3.4"/></svg>'
};

// Which glyph leads each filter's combobox.
var COMBO_ICON = {
  coffee: 'coffee', roaster: 'store', grinder: 'grinder', method: 'filter', style: 'book'
};

/* ---------------------------------------------------------
   6. Filters
   --------------------------------------------------------- */

var filters = { q: '', coffee: '', roaster: '', grinder: '', method: '', style: '', fav: false, sort: 'new', kind: '' };
/* Which set the comboboxes read and write. Home points it at the live
   filters; the filters page points it at its own draft, so nothing the
   page touches reaches the list until Apply. */
var filterTarget = filters;

// Mobile only: whether the coffee/roaster/grinder/method/style/sort group
// is expanded under "More filters". A module-level flag rather than
// something read off the DOM, since renderHome() rebuilds the filter bar
// on every keystroke and every filter change — it has to survive that.

// Cupform v3.1's Combobox: "Select for a list that outgrew a list. Typing
// filters the options; the field still resolves to exactly one value."
// Every entity filter (coffee, roaster, grinder, method, style) uses one —
// only one open at a time, so a single pair of module-level slots covers
// all of them, same reason filtersExpanded is module-level: renderHome()
// rebuilds the whole bar on every keystroke.
var openCombo = null; // 'coffee' | 'roaster' | 'grinder' | 'method' | 'style' | null
var comboQuery = '';

function filtersActive() {
  return !!(filters.q || filters.coffee || filters.roaster || filters.grinder || filters.method || filters.style || filters.fav);
}

// How many of the filters tucked under "More filters" are set — shown as
// a badge on the toggle so collapsing them doesn't hide that they're active.
function moreFiltersCount() {
  return ['coffee', 'roaster', 'grinder', 'method', 'style'].filter(function (k) { return !!filters[k]; }).length;
}

// Display name for a coffee's roaster: the linked record if it resolves,
// otherwise the legacy string, so a library mid-migration still reads right.
function roasterNameOf(c) {
  if (!c) return '';
  var ro = c.roasterId ? findIn('roaster', c.roasterId) : null;
  if (ro) return ro.name;
  return (c.roaster || '').trim();
}

function roasterIdOf(r) {
  var c = findIn('coffee', r.coffeeId);
  return c ? (c.roasterId || '') : '';
}

function roasterOf(r) {
  return roasterNameOf(findIn('coffee', r.coffeeId));
}

function allRoasters() {
  return coll('roaster').slice().sort(function (a, b) { return a.name.localeCompare(b.name); });
}

function visibleRecipes(f) {
  f = f || filters;
  var q = f.q.trim().toLowerCase();
  var out = state.recipes.filter(function (r) {
    if (f.coffee && r.coffeeId !== f.coffee) return false;
    if (f.roaster && roasterIdOf(r) !== f.roaster) return false;
    if (f.grinder && r.grinderId !== f.grinder) return false;
    if (f.method && r.methodId !== f.method) return false;
    if (f.kind && brewerOf(r) !== f.kind) return false;
    if (f.style && r.styleId !== f.style) return false;
    if (f.fav && !r.fav) return false;
    if (q) {
      var hay = [titleOf(r), nameOf('coffee', r.coffeeId), roasterOf(r), nameOf('grinder', r.grinderId),
        nameOf('method', r.methodId), nameOf('style', r.styleId), r.notes, r.grindSize]
        .join(' ').toLowerCase();
      if (hay.indexOf(q) === -1) return false;
    }
    return true;
  });

  out.sort(function (a, b) {
    if (f.sort === 'old') return a.createdAt - b.createdAt;
    if (f.sort === 'rating') return (b.rating || 0) - (a.rating || 0) || b.createdAt - a.createdAt;
    if (f.sort === 'coffee') return titleOf(a).localeCompare(titleOf(b));
    return b.createdAt - a.createdAt;
  });
  return out;
}

/* ---------------------------------------------------------
   7. Views
   --------------------------------------------------------- */

var view = document.getElementById('view');

// Standard Google "G" mark for the sign-in button, per Google's brand guidelines.
var GOOGLE_G_ICON = '<svg viewBox="0 0 48 48" class="ico" aria-hidden="true">' +
  '<path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.9 2.4 30.5 0 24 0 14.6 0 6.5 5.4 2.5 13.2l7.9 6.1C12.3 13 17.6 9.5 24 9.5z"/>' +
  '<path fill="#4285F4" d="M46.5 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.6c-.5 3-2.2 5.5-4.7 7.2l7.4 5.7C43.7 37.6 46.5 31.6 46.5 24.5z"/>' +
  '<path fill="#FBBC05" d="M10.4 19.3c-.5 1.4-.8 3-.8 4.7s.3 3.3.8 4.7l-7.9 6.1C.9 31.6 0 28.1 0 24s.9-7.6 2.5-10.8z"/>' +
  '<path fill="#34A853" d="M24 48c6.5 0 12-2.1 15.9-5.9l-7.4-5.7c-2.1 1.4-4.8 2.2-8.5 2.2-6.4 0-11.7-3.5-13.6-8.7l-7.9 6.1C6.5 42.6 14.6 48 24 48z"/>' +
  '</svg>';

/* The tab bar's height is not a constant: it grows by the home-indicator
   inset on phones that have one, and the bar disappears entirely on
   desktop. Anything that has to sit above it — the pinned brew action,
   Back to top, the page's own bottom padding — measures it rather than
   guessing, which is how a 16px gap opened up under the brew bar. */
/* ---- coffee details ----
   Brewer icons: each method gets a drawing of its brewer instead of a
   two-letter monogram, matched on the method's name (then its kind), so
   "Espresso — DEX basket" and "Espresso — 3Bomber" share the portafilter. */
var BREWER_SVG = {
  v60: '<path d="M4 6h16l-6 11h-4z"/><path d="M6.4 10h11.2" opacity=".45"/><path d="M9 20h6"/>',
  origami: '<path d="M3 6h18l-6.5 10h-5z"/><path d="M8 6l2 10M16 6l-2 10"/><path d="M10 19h4"/>',
  espresso: '<path d="M4 8h12v3a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5z"/><path d="M16 9h4"/><path d="M8 19h4"/>',
  moka: '<path d="M7 4h10l-1.5 7h-7z"/><path d="M8.5 11h7l1.5 9H7z"/><path d="M17 6h2v4"/>',
  flat: '<path d="M4 6h16l-4 9H8z"/><path d="M9 15h6v3H9z"/>',
  chemex: '<path d="M6 3h12l-4 8 4 9H6l4-9z"/><path d="M9.5 11h5"/>',
  aeropress: '<rect x="7" y="3" width="10" height="13" rx="1"/><path d="M5 16h14M9 19.5h6"/>',
  press: '<rect x="6" y="7" width="11" height="13" rx="1.5"/><path d="M11.5 3v10M8.5 13h6"/><path d="M17 10h2v6h-2"/>',
  drip: '<rect x="4" y="3" width="16" height="5" rx="1"/><path d="M6 8v12h12V8"/><path d="M9 13h6v5H9z"/>',
  bean: '<g transform="rotate(-28 12 12)"><ellipse cx="12" cy="12" rx="6.4" ry="9.4"/><path d="M12 4.4c-2 2.5-2 5 0 7.6s2 5.1 0 7.6"/></g>'
};

/* Method types. The method form picks one of these; older libraries carry
   free text ("Pressure", "Imersão"…), which is read for its meaning. The
   type decides the timer's drawing and backs up the icon when the name
   says nothing. */
var METHOD_TYPES = ['Pour over', 'Immersion', 'Espresso', 'AeroPress', 'Moka pot', 'Cold brew'];

function typeFromText(text) {
  var k = String(text || '').toLowerCase();
  if (!k) return '';
  if (/aeropress/.test(k)) return 'AeroPress';
  if (/cold/.test(k)) return 'Cold brew';
  if (/immers|imers|french|prensa/.test(k)) return 'Immersion';
  if (/espresso|pressure|press[aã]o/.test(k)) return 'Espresso';
  if (/moka|stovetop|fog[aã]o/.test(k)) return 'Moka pot';
  // A drip machine is a filter brew, so it reads as pour over.
  if (/pour|coado|filtro|drip|cafeteira|machine|m[aá]quina|gotej/.test(k)) return 'Pour over';
  return '';
}

// The brewer a name points at, or '' when the name says nothing.
function brewerFromName(me) {
  var n = (me && me.name || '').toLowerCase();
  if (/origami/.test(n)) return 'origami';
  if (/v60|hario|cone|cono/.test(n)) return 'v60';
  if (/aeropress/.test(n)) return 'aeropress';
  if (/espresso|portafilter/.test(n)) return 'espresso';
  if (/moka|bialetti|stovetop|italiana/.test(n)) return 'moka';
  if (/b75|kalita|wave|flat|april|orea/.test(n)) return 'flat';
  if (/chemex/.test(n)) return 'chemex';
  if (/french|prensa|press|clever|immers|cold/.test(n)) return 'press';
  if (/drip|cafeteira|machine|m[aá]quina/.test(n)) return 'drip';
  return '';
}

var TYPE_BREWER = { 'Pour over': 'v60', 'Immersion': 'press', 'Espresso': 'espresso', 'AeroPress': 'aeropress',
  'Moka pot': 'moka', 'Cold brew': 'press' };
var BREWER_TYPE = { v60: 'Pour over', origami: 'Pour over', flat: 'Pour over', chemex: 'Pour over', aeropress: 'AeroPress',
  espresso: 'Espresso', moka: 'Moka pot', press: 'Immersion', drip: 'Pour over' };

// The method's type: what the form chose, else what its name implies.
function methodType(me) {
  if (!me) return '';
  if (/aeropress/i.test(me.name || '')) return 'AeroPress';
  return typeFromText(me.kind) || BREWER_TYPE[brewerFromName(me)] || '';
}

function brewerKey(me) {
  if (!me) return 'bean';
  return brewerFromName(me) || TYPE_BREWER[methodType(me)] || 'bean';
}

// Which drawing the timer shows for a recipe's method and plan.
function animKindFor(me, plan) {
  var ty = methodType(me);
  if (ty === 'AeroPress') return 'aero';
  if (ty === 'Espresso') return 'shot';
  if (ty === 'Immersion' || ty === 'Cold brew') return 'immersion';
  if (ty === 'Moka pot') return 'moka';
  return plan.water ? 'pour' : '';
}

function brewerIcon(me) {
  return '<svg viewBox="0 0 24 24" class="ico brewer-ico" aria-hidden="true">' + BREWER_SVG[brewerKey(me)] + '</svg>';
}

/* ---- appearance ----
   Dark is F4 as designed; light is the same layout on warm white, with
   frosted white glass. "Device" follows the phone's own setting and is
   the default, so the app matches the sign-in screen until someone
   picks Dark or Light. The
   choice is per device (localStorage), like the language. index.html
   applies it before the stylesheet paints, so a light phone never
   flashes dark on load; this keeps it current afterwards. */
var themeChoice = (function () {
  try { return localStorage.getItem('brewTheme') || 'auto'; } catch (e) { return 'auto'; }
})();
var themeQuery = window.matchMedia('(prefers-color-scheme: light)');

function applyTheme(device) {
  var choice = device ? 'auto' : themeChoice;
  var mode = choice === 'auto' ? (themeQuery.matches ? 'light' : 'dark') : choice;
  document.documentElement.setAttribute('data-theme', mode);
  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', mode === 'light' ? '#F4F2EE' : '#111010');
  var cs = document.querySelector('meta[name="color-scheme"]');
  if (cs) cs.setAttribute('content', mode);
}

function setTheme(choice) {
  themeChoice = choice;
  try { localStorage.setItem('brewTheme', choice); } catch (e) { /* private mode */ }
  applyTheme();
}

applyTheme();
if (themeQuery.addEventListener) themeQuery.addEventListener('change', function () {
  if (authPhase === 'signedOut') applyTheme(true);
  else if (themeChoice === 'auto') applyTheme();
});

/* ---- liquid glass ----
   Floating controls are glass in the iOS sense: the page behind is
   blurred and saturated (every engine), and on Chromium it is also bent
   at the rim, the way a thick lens bends what is under its edge. That
   bend is an SVG displacement filter driven by a map drawn to the
   element's exact size and corner radius: each pixel says how far, and
   which way, to look for the backdrop — strongest at the rim, nothing in
   the middle. Red, green and blue are bent by slightly different amounts,
   which leaves the faint colour fringe real glass has. Safari and Firefox
   cannot run an SVG filter as a backdrop filter, so they get the blur,
   the tint and the specular rim without the bend — still glass.

   Anything marked data-glass gets the bend; its value is the blur in px. */
var GLASS_BEND = !!navigator.userAgentData && !!(window.CSS && CSS.supports &&
  CSS.supports('backdrop-filter', 'url(#g)'));

function glassQuiet() {
  return window.matchMedia('(prefers-reduced-transparency: reduce)').matches;
}

function glassMap(w, h, r) {
  var c = document.createElement('canvas');
  c.width = w; c.height = h;
  var ctx = c.getContext('2d');
  var img = ctx.createImageData(w, h);
  var hw = w / 2, hh = h / 2;
  // Signed distance to a rounded rectangle: negative inside.
  function sdf(px, py) {
    var qx = Math.abs(px - hw) - (hw - r), qy = Math.abs(py - hh) - (hh - r);
    var ox = Math.max(qx, 0), oy = Math.max(qy, 0);
    return Math.sqrt(ox * ox + oy * oy) + Math.min(Math.max(qx, qy), 0) - r;
  }
  var rim = Math.min(20, hw, hh);
  for (var y = 0; y < h; y++) {
    for (var x = 0; x < w; x++) {
      var px = x + 0.5, py = y + 0.5, i = (y * w + x) * 4;
      var depth = -sdf(px, py);
      var k = depth >= rim ? 0 : Math.pow(1 - Math.max(depth, 0) / rim, 2);
      var nx = 0, ny = 0;
      if (k) {
        nx = sdf(px + 1, py) - sdf(px - 1, py);
        ny = sdf(px, py + 1) - sdf(px, py - 1);
        var n = Math.sqrt(nx * nx + ny * ny) || 1;
        nx /= n; ny /= n;
      }
      // Look inward from the rim: the edge shows what is further in.
      img.data[i] = 128 - 127 * k * nx;
      img.data[i + 1] = 128 - 127 * k * ny;
      img.data[i + 2] = 128;
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return c.toDataURL();
}

function glassFilter(w, h, r) {
  var id = 'glass-' + w + 'x' + h + 'r' + r;
  if (document.getElementById(id)) return id;
  var host = document.getElementById('glassDefs');
  if (!host) {
    host = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    host.id = 'glassDefs';
    host.setAttribute('aria-hidden', 'true');
    host.setAttribute('style', 'position:absolute;width:0;height:0;overflow:hidden');
    document.body.appendChild(host);
  }
  // One filter per size, shared by every element of that size; a window
  // resized through many widths should not keep them all.
  if (host.childNodes.length > 40) host.innerHTML = '';
  var s = Math.round(Math.min(26, Math.min(w, h) * 0.45));
  function pass(scale, row, name) {
    return '<feDisplacementMap in="SourceGraphic" in2="map" scale="' + scale + '" xChannelSelector="R" yChannelSelector="G" result="d' + name + '"/>' +
      '<feColorMatrix in="d' + name + '" type="matrix" values="' + row + '" result="' + name + '"/>';
  }
  host.insertAdjacentHTML('beforeend',
    '<filter id="' + id + '" x="0" y="0" width="' + w + '" height="' + h + '" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB">' +
      '<feImage href="' + glassMap(w, h, r) + '" x="0" y="0" width="' + w + '" height="' + h + '" preserveAspectRatio="none" result="map"/>' +
      pass(s, '1 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 1 0', 'r') +
      pass(s + 4, '0 0 0 0 0 0 1 0 0 0 0 0 0 0 0 0 0 0 1 0', 'g') +
      pass(s + 8, '0 0 0 0 0 0 0 0 0 0 0 0 1 0 0 0 0 0 1 0', 'b') +
      '<feBlend in="r" in2="g" mode="screen" result="rg"/>' +
      '<feBlend in="rg" in2="b" mode="screen"/>' +
    '</filter>');
  return id;
}

function glassBend(el, blur) {
  if (!el) return;
  if (!GLASS_BEND || glassQuiet()) { el.style.backdropFilter = ''; return; }
  var w = Math.round(el.offsetWidth), h = Math.round(el.offsetHeight);
  if (!w || !h) return;
  var r = Math.round(Math.min(parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0, w / 2, h / 2));
  el.style.backdropFilter = 'url(#' + glassFilter(w, h, r) + ') blur(' + blur + 'px) saturate(190%) brightness(1.08)';
  document.documentElement.classList.add('glass-bend');
}

function glassAll(root) {
  var els = (root || document).querySelectorAll('[data-glass]');
  for (var i = 0; i < els.length; i++) glassBend(els[i], Number(els[i].getAttribute('data-glass')) || 5);
}

/* The selected tab sits under a lens that slides between tabs, stretching
   as it travels and settling with a little give — the same move the iOS
   tab bar makes. `from` is where the lens was ({x, y, w, h}), or null to
   place it without moving. */
function slideLens(lens, from, to) {
  var end = 'translate(' + to.x + 'px,' + to.y + 'px)';
  lens.style.width = to.w + 'px';
  lens.style.height = to.h + 'px';
  lens.style.transform = end;
  lens.classList.add('is-placed');
  lens._pos = to;
  if (!from || (from.x === to.x && from.w === to.w) || !lens.animate ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  var mx = (from.x + to.x) / 2, mw = (from.w + to.w) / 2, nudge = to.x > from.x ? 3 : -3;
  lens.animate([
    { transform: 'translate(' + from.x + 'px,' + from.y + 'px)', width: from.w + 'px' },
    { transform: 'translate(' + mx + 'px,' + to.y + 'px) scale(1.18,.88)', width: mw + 'px', offset: 0.45 },
    { transform: 'translate(' + (to.x + nudge) + 'px,' + to.y + 'px) scale(.97,1.03)', width: to.w + 'px', offset: 0.8 },
    { transform: end, width: to.w + 'px' }
  ], { duration: 480, easing: 'cubic-bezier(.3,.7,.25,1)' });
}

function lensPos(box) {
  var lens = box && box.querySelector('.tab-lens');
  return (lens && lens._pos) || null;
}

// Puts (or slides) a tab group's lens onto its .on tab. The lens is made
// here when the group's markup has none, so repainting a group's buttons
// needs no lens markup of its own.
function tabsLens(box, from) {
  if (!box) return;
  var lens = box.querySelector('.tab-lens');
  if (!lens) {
    lens = document.createElement('span');
    lens.className = 'tab-lens';
    lens.setAttribute('aria-hidden', 'true');
    box.insertBefore(lens, box.firstChild);
  }
  var on = box.querySelector('.on');
  if (!on) { lens.classList.remove('is-placed'); return; }
  slideLens(lens, from, { x: on.offsetLeft, y: on.offsetTop, w: on.offsetWidth, h: on.offsetHeight });
}

function placeLens(animate) {
  var nav = document.getElementById('appNav');
  var lens = nav && nav.querySelector('.nav-lens');
  if (!lens) return;
  var on = nav.querySelector('[data-nav].on');
  if (!on || nav.hidden || getComputedStyle(lens).display === 'none') { lens._pos = null; return; }
  slideLens(lens, animate ? lens._pos : null,
    { x: on.offsetLeft, y: on.offsetTop, w: on.offsetWidth, h: on.offsetHeight });
}

function measureNav() {
  var nav = document.getElementById('appNav');
  var shown = nav && !nav.hidden && getComputedStyle(nav).display !== 'none';
  var side = shown && getComputedStyle(nav).position === 'fixed' &&
    window.matchMedia('(min-width:861px)').matches;
  // Height when it is a bottom bar, width when it is a sidebar, zero for
  // both when it is not on screen at all — the sign-in screen has no nav,
  // and reserving the sidebar's width there left the page inset by 232px
  // with the hero unable to reach the left edge.
  // The capsule floats clear of the bottom edge, so what has to be kept
  // free is everything from its top down — not just its own height.
  var reserve = (shown && !side) ? Math.max(0, Math.round(window.innerHeight - nav.getBoundingClientRect().top)) : 0;
  document.documentElement.style.setProperty('--nav-h', reserve + 'px');
  document.documentElement.style.setProperty('--nav-w', (side ? nav.offsetWidth : 0) + 'px');
  if (shown && !side) { glassBend(nav, 5); placeLens(false); }
  else if (nav) nav.style.backdropFilter = '';
  glassAll();
}

function updateNav() {
  var nav = document.getElementById('appNav');
  if (!nav) return;

  var hash = location.hash || '#/';

  // The nav is the app's whole chrome now, so it only exists once there is
  // an app to navigate — the sign-in gate owns the screen on its own.
  nav.hidden = authPhase !== 'ready' || !currentUser;
  // On a phone a recipe tucks the capsule away (CSS, keyed off this class):
  // that page pins its own Start brewing bar where the capsule would sit,
  // and has a back button for the way out. The desktop sidebar stays.
  document.body.classList.toggle('on-recipe', hash.indexOf('#/r/') === 0);
  measureNav();

  var here = hash === '#/account' || hash.indexOf('#/admin') === 0 ? 'account'
    : hash === '#/library' ? 'library'
    : hash === '#/ranking' ? 'ranking'
    : hash.indexOf('#/r/') === 0 ? 'home'
    : 'home';
  var items = nav.querySelectorAll('[data-nav]');
  for (var i = 0; i < items.length; i++) {
    var on = items[i].getAttribute('data-nav') === here;
    items[i].classList.toggle('on', on);
    if (on) items[i].setAttribute('aria-current', 'page');
    else items[i].removeAttribute('aria-current');
  }
  placeLens(true);
}

function renderGate(title, message, footHTML) {
  view.innerHTML = '<div class="gate"><div class="gate-card">' +
    ICON.bean +
    '<h1>' + esc(title) + '</h1>' +
    '<p class="gate-msg">' + message + '</p>' +
    (footHTML || '') +
  '</div></div>';
}

/* While the library loads: the home screen's shape in shimmering blocks —
   the header, the method tabs, a Recent card, search and a few recipe
   cards — so the page that arrives lands where its outline already was. */
function renderLoading() {
  function card() {
    return '<div class="hcard skel-card" aria-hidden="true"><div class="hc-top">' +
      '<span class="skel" style="width:42px;height:42px;border-radius:13px"></span>' +
      '<span class="skel-lines"><span class="skel" style="width:58%;height:14px"></span>' +
      '<span class="skel" style="width:38%;height:11px"></span></span></div>' +
      '<div class="hc-strip"><span class="skel" style="width:100%;height:28px"></span></div></div>';
  }
  view.innerHTML = '<div class="home skel-home" role="status" aria-busy="true">' +
    '<span class="sr-only">' + esc(t('Brewing your library…')) + '</span>' +
    '<div class="home-head" aria-hidden="true"><div class="skel-lines">' +
      '<span class="skel" style="width:120px;height:12px"></span>' +
      '<span class="skel" style="width:190px;height:26px"></span></div>' +
      '<span class="skel" style="width:44px;height:44px;border-radius:50%"></span></div>' +
    '<span class="skel skel-tabs" aria-hidden="true"></span>' +
    '<span class="skel skel-sec" aria-hidden="true"></span>' +
    '<div class="skel skel-slide" aria-hidden="true"></div>' +
    '<span class="skel skel-search" aria-hidden="true"></span>' +
    '<span class="skel skel-sec" aria-hidden="true"></span>' +
    '<div class="hrows hcards">' + card() + card() + card() + '</div>' +
  '</div>';
}

/* The one screen a first-time visitor sees, so it gets a picture and a
   reason rather than a bean and a button. Its own layout, not renderGate:
   loading and the connection error are momentary states that want to stay
   small and quiet, and dressing them up would be dressing up a failure. */
/* The sign-in screen: the app's own bag label — the bean, the name, a
   ruled grid of what is inside — over the pitch and Google's button.
   It follows the device's light or dark setting, not the saved
   appearance, which belongs to an account that is not signed in yet. */
function renderSignIn() {
  applyTheme(true);
  function fact(k, v) {
    return '<span class="ll-fact"><span class="k">' + esc(t(k)) + '</span><span class="v">' + esc(t(v)) + '</span></span>';
  }
  view.innerHTML = '<div class="gate-screen login">' +
    '<div class="login-hero">' +
      '<div class="login-label" aria-hidden="true">' +
        '<span class="bl-valve"><i></i></span>' +
        '<svg class="login-bean" viewBox="0 0 24 24">' + BREWER_SVG.bean + '</svg>' +
        '<span class="ll-kicker">' + esc(t('Your coffee · every device')) + '</span>' +
        '<span class="ll-name">Brew Library</span>' +
        '<span class="ll-grid">' +
          fact('Contents', 'Recipes') + fact('Pours', 'Timed') + fact('Dose', 'Scales') + fact('Sync', 'Live') +
        '</span>' +
      '</div>' +
    '</div>' +
    '<div class="login-sheet">' +
      '<h1>' + esc(t('Every recipe you have dialled in, on every device.')) + '</h1>' +
      '<p class="gate-lede">' + esc(t('Sign in to open your library — pour schedules scale themselves to whatever dose you brew today.')) + '</p>' +
      '<button class="btn btn-google" data-action="sign-in">' + GOOGLE_G_ICON +
        '<span>' + esc(t('Continue with Google')) + '</span></button>' +
      '<p class="gate-foot">' + esc(t('Open to anyone with a Google account. Your recipes are never shared between accounts.')) + '</p>' +
    '</div>' +
  '</div>';
}

function renderFirebaseError() {
  renderGate(t('Can’t connect'), 'The sync service didn’t load — check your connection and reload the page.', '');
}

/* ---- page transitions ----
   Arriving somewhere new plays a transition, phone first: a recipe slides
   in from the right over the page you came from and slides back out to
   the right when you leave it; switching tabs drifts the new page in from
   the side of the tab you picked. Re-renders of the page already shown
   (a keystroke, a data refresh) stay instant.

   It runs on the View Transitions API, which animates snapshots rather
   than the live page, so the pinned bars (the tab bar, a recipe's Start
   brewing bar, sticky filters) are never moved by a transform. Browsers
   without it get a plain fade. */
var NAV_TABS = ['home', 'library', 'ranking', 'account'];
var shownRoute = null, navPending = false, navToken = 0, uaSwipeAt = 0;
var reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
var IOS_WEBKIT = /iP(hone|ad|od)/.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
var phoneWidth = window.matchMedia('(max-width:640px)');

// Safari's edge swipe back already slides the page; don't slide it twice.
window.addEventListener('popstate', function (ev) { if (ev.hasUAVisualTransition) uaSwipeAt = Date.now(); });

function routeKey() {
  if (authPhase === 'loading') return 'loading';
  if (authPhase !== 'ready') return 'gate';
  var hash = location.hash || '#/';
  if (hash.indexOf('#/r/') === 0 || hash.indexOf('#/admin') === 0) return hash;
  return { '#/account': 'account', '#/library': 'library', '#/ranking': 'ranking' }[hash] || 'home';
}

function navKind(from, to) {
  // The loading skeleton is replaced in place: it already has the page's shape.
  if (from === 'loading') return '';
  if (from === 'gate' || to === 'gate') return 'fade';
  if (to.indexOf('#/r/') === 0) return 'push';
  if (from.indexOf('#/r/') === 0) return 'pop';
  if (to.indexOf('#/admin') === 0) return from.indexOf('#/admin/u/') === 0 ? 'pop' : 'push';
  if (from.indexOf('#/admin') === 0) return 'pop';
  return NAV_TABS.indexOf(to) > NAV_TABS.indexOf(from) ? 'tab-fwd' : 'tab-back';
}

function render() {
  var from = shownRoute, to = routeKey();
  if (from === to) {
    // A transition about to paint will render the latest state anyway.
    if (!navPending) renderPage(false);
    return;
  }
  shownRoute = to;
  var kind = from ? navKind(from, to) : '';
  var update = function () { navPending = false; renderPage(kind !== 'pop'); };
  if (!kind || reduceMotion.matches || document.hidden || Date.now() - uaSwipeAt < 1000) { update(); return; }
  // iOS (Safari's engine, which every iPhone browser uses) snapshots the
  // glass capsule without its blur, and swapping between the picture and
  // the live capsule flashes. Moving between tabs there fades the page
  // alone and leaves the capsule live; a recipe still slides in and out.
  if (IOS_WEBKIT && view.animate && kind !== 'push' && kind !== 'pop') { swapPage(kind, update); return; }
  if (!document.startViewTransition) {
    update();
    view.classList.remove('view-fade'); void view.offsetWidth; view.classList.add('view-fade');
    return;
  }
  var root = document.documentElement, token = ++navToken;
  root.setAttribute('data-nav', kind);
  navPending = true;
  var vt = document.startViewTransition(update);
  vt.finished.finally(function () { if (token === navToken) root.removeAttribute('data-nav'); });
}

/* The tab change on iOS, drawn by hand on the live page instead of a
   view transition: the old page fades out, then the new one drifts in
   24px from the side of the tab picked, as the view transition does
   elsewhere. Only the page's own content moves; the capsule stays live.
   A tap mid-way finishes the swap at once and starts its own. */
var swapToken = 0;
function swapPage(kind, update) {
  var token = ++swapToken, page = view.firstElementChild;
  navPending = true;
  var done = false;
  function arrive() {
    if (done || token !== swapToken) return;
    done = true;
    update();
    var next = view.firstElementChild;
    if (!next) return;
    var dx = kind === 'tab-back' ? -24 : kind === 'tab-fwd' ? 24 : 0;
    next.animate([{ opacity: 0, transform: 'translateX(' + dx + 'px)' }, { opacity: 1, transform: 'none' }],
      { duration: 320, easing: 'cubic-bezier(.22,.8,.24,1)' });
  }
  if (!page) { arrive(); return; }
  var out = page.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 140, easing: 'ease-out', fill: 'forwards' });
  out.onfinish = arrive;
  out.oncancel = arrive;
  // The page arrives on time even where the fade is held back (a paused
  // or throttled page never reports the animation finished).
  setTimeout(arrive, 180);
}

// arriving: the page is new on screen, so home plays its entrance.
function renderPage(arriving) {
  updateNav();

  if (authPhase === 'loading' || (authPhase === 'ready' && !state)) { renderLoading(); return; }
  if (authPhase === 'signedOut') { renderSignIn(); return; }
  // Signed in: back to the account's own appearance.
  applyTheme();
  if (authPhase === 'error') { renderFirebaseError(); return; }
  checkBadges();

  var hash = location.hash || '#/';
  var m = hash.match(/^#\/r\/(.+)$/);
  if (!m) doseView = { id: null, dose: null };
  // A repaint of the page already shown (a favourite tapped, data synced)
  // keeps your place; arriving starts at the top.
  // Leaving the dashboard stops its live reads of every account.
  if (hash.indexOf('#/admin') !== 0) adminUnwatch();
  // A badge's card stays open only while its page does.
  if (hash !== '#/account') journey.pop = '';
  if (m) renderDetail(decodeURIComponent(m[1]), !arriving);
  else if (hash.indexOf('#/admin') === 0) renderAdmin(hash);
  else if (hash === '#/account') renderAccount();
  else if (hash === '#/library') renderLibrary();
  else if (hash === '#/ranking') renderRanking(!arriving);
  else renderHome(arriving);
  closeMenu();
}

/* ---- empty states ----
   Every page that can come up empty says so with a small drawing that
   moves — a line sketch in the icon style, a loop a few seconds long —
   then a headline, one line of copy and the way forward. The drawings
   move with SVG's own <animate>, which the stylesheet's reduced-motion
   rule can't reach, so with reduced motion they're drawn at rest. */
function esMove(markup) { return reduceMotion.matches ? '' : markup; }
function an(attr, values, keyTimes, dur, begin) {
  return esMove('<animate attributeName="' + attr + '" values="' + values + '"' +
    (keyTimes ? ' keyTimes="' + keyTimes + '"' : '') + ' dur="' + dur + 's"' +
    (begin ? ' begin="' + begin + 's"' : '') + ' repeatCount="indefinite"/>');
}
function anT(type, values, keyTimes, dur) {
  return esMove('<animateTransform attributeName="transform" type="' + type + '" values="' + values + '"' +
    (keyTimes ? ' keyTimes="' + keyTimes + '"' : '') + ' dur="' + dur + 's" repeatCount="indefinite"/>');
}
function esSvg(inner, h) {
  h = h || 150;
  return '<svg class="es-art" viewBox="0 0 180 ' + h + '" width="180" height="' + h + '" fill="none" aria-hidden="true">' + inner + '</svg>';
}
var ES_DRIPPER = '<path class="es-s" d="M50 30H130" stroke-width="2" stroke-linecap="round"/>' +
  '<path class="es-s" d="M58 30L80 74H100L122 30" stroke-width="2" stroke-linejoin="round"/>' +
  '<path class="es-s" d="M84 74V82H96V74" stroke-width="2" stroke-linejoin="round"/>';

var ES_ART = {
  // Home, no recipes: a drop forms under the dripper and falls into the
  // empty cup, passing behind its front rim.
  drip: function () {
    return esSvg(
      '<path class="es-l" d="M44 150H136" stroke-width="2" stroke-linecap="round"/>' + ES_DRIPPER +
      '<path class="es-l" d="M74 40L86 64M106 40L94 64" stroke-width="1.5" stroke-linecap="round"/>' +
      '<path class="es-s" d="M60 106A30 6 0 0 1 120 106" stroke-width="2"/>' +
      '<ellipse class="es-a" cx="90" cy="107" rx="0" ry="0" stroke-width="1.5">' +
        an('rx', '0;0;20;20', '0;0.42;0.8;1', 2.6) + an('ry', '0;0;3;3', '0;0.42;0.8;1', 2.6) +
        an('opacity', '0;0;0.9;0;0', '0;0.42;0.47;0.8;1', 2.6) + '</ellipse>' +
      '<path class="es-af" d="M90 84C93 88 94 90 94 92A4 4 0 0 1 86 92C86 90 87 88 90 84Z">' +
        anT('translate', '0 -6;0 0;0 32;0 32', '0;0.25;0.5;1', 2.6) +
        an('opacity', '0;1;1;0;0', '0;0.2;0.5;0.52;1', 2.6) + '</path>' +
      '<path class="es-s es-bg" d="M60 106A30 6 0 0 0 120 106V128Q120 146 102 146H78Q60 146 60 128Z" stroke-width="2" stroke-linejoin="round"/>' +
      '<path class="es-s" d="M120 113Q134 113 134 123Q134 133 120 133" stroke-width="2" stroke-linecap="round"/>');
  },
  // Home, nothing matches: the cup under the dripper stays empty, its
  // outline blinking.
  sieve: function () {
    return esSvg(ES_DRIPPER +
      '<g>' + an('opacity', '1;1;0.15;0.15;1', '0;0.4;0.5;0.9;1', 1.8) +
        '<path class="es-a" d="M62 100H118V120Q118 138 100 138H80Q62 138 62 120Z" stroke-width="2" stroke-dasharray="4 6" stroke-linecap="round" stroke-linejoin="round"/>' +
        '<path class="es-a" d="M118 107Q131 107 131 116Q131 125 118 125" stroke-width="2" stroke-dasharray="4 6" stroke-linecap="round"/>' +
      '</g>');
  },
  // Ranking: a steaming cup lands on the top step of an empty podium.
  podium: function () {
    return esSvg(
      '<g>' + anT('translate', '0 -18;0 2;0 0;0 0;0 0', '0;0.12;0.17;0.85;1', 4.4) +
        an('opacity', '0;1;1;0;0', '0;0.08;0.8;0.9;1', 4.4) +
        '<path class="es-a" d="M78 54H102V63Q102 74 92 74H88Q78 74 78 63Z" stroke-width="2" stroke-linejoin="round"/>' +
        '<path class="es-a" d="M102 58Q109 58 109 63Q109 68 102 68" stroke-width="2" stroke-linecap="round"/>' +
        '<g>' + an('opacity', '0;0;1;0.35;1;0;0', '0;0.2;0.32;0.5;0.68;0.8;1', 4.4) +
          '<path class="es-a" d="M86 48q-3-5 0-10q3-5 0-10M95 48q-3-5 0-10q3-5 0-10" stroke-width="1.6" stroke-linecap="round"/></g>' +
      '</g>' +
      '<rect class="es-s" x="40" y="92" width="32" height="40" rx="3" stroke-width="2"/>' +
      '<rect class="es-s" x="74" y="76" width="32" height="56" rx="3" stroke-width="2"/>' +
      '<rect class="es-s" x="108" y="102" width="32" height="30" rx="3" stroke-width="2"/>' +
      '<text class="es-num" x="90" y="98" text-anchor="middle">1</text>' +
      '<text class="es-num" x="56" y="114" text-anchor="middle">2</text>' +
      '<text class="es-num" x="124" y="121" text-anchor="middle">3</text>' +
      '<path class="es-l" d="M28 132H152" stroke-width="2" stroke-linecap="round"/>', 140);
  },
  // Library tabs, one drawing each. Coffees: a block-bottom bag in three
  // quarters — folded top with its tin tie, one-way valve, the side gusset
  // and its V-fold — with a question mark that writes itself on the label
  // and shrugs.
  coffee: function () {
    var still = reduceMotion.matches;
    return esSvg(
      '<path class="es-l" d="M40 140H140" stroke-width="2" stroke-linecap="round"/>' +
      '<path class="es-s es-lf" d="M106 46L126 42V132L106 136Z" stroke-width="2" stroke-linejoin="round"/>' +
      '<path class="es-s" d="M106 46L116 58L126 42" stroke-width="1.6" stroke-linejoin="round"/>' +
      '<path class="es-s" d="M116 58V134" stroke-width="1.4" stroke-linecap="round" opacity="0.45"/>' +
      '<path class="es-s" d="M52 46H106V136H56Q52 136 52 132Z" stroke-width="2" stroke-linejoin="round"/>' +
      '<path class="es-s es-lf" d="M106 32L126 28V42L106 46Z" stroke-width="2" stroke-linejoin="round"/>' +
      '<path class="es-s es-bg" d="M52 32H106V46H52Z" stroke-width="2" stroke-linejoin="round"/>' +
      '<path class="es-s" d="M44 43L47 39H106L126 35L132 33.8L134 37.5" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>' +
      '<circle class="es-s" cx="98" cy="56" r="4.5" stroke-width="1.6"/>' +
      '<circle class="es-s" cx="98" cy="56" r="1.6" stroke-width="1.4"/>' +
      '<rect class="es-l" x="59" y="66" width="40" height="54" rx="4" stroke-width="1.6"/>' +
      '<g>' + anT('rotate', '0 79 95;0 79 95;-9 79 95;8 79 95;-4 79 95;0 79 95;0 79 95', '0;0.4;0.5;0.6;0.68;0.75;1', 3.4) +
        an('opacity', '1;1;0;0', '0;0.86;0.94;1', 3.4) +
        '<path class="es-a" d="M71 86q0-9 8-9q8 0 8 8q0 5-5 7q-3 1.5-3 5v3" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"' +
          (still ? '>' : ' stroke-dasharray="46" stroke-dashoffset="46">') + an('stroke-dashoffset', '46;46;0;0', '0;0.06;0.34;1', 3.4) + '</path>' +
        '<circle class="es-af" cx="79" cy="108" r="2.2"' + (still ? '>' : ' opacity="0">') +
          an('opacity', '0;0;1;1', '0;0.36;0.4;1', 3.4) + an('r', '0;0;3.2;2.2;2.2', '0;0.36;0.41;0.46;1', 3.4) + '</circle>' +
      '</g>');
  },
  // Roasters: the drum turns over a flickering flame.
  roaster: function () {
    return esSvg(
      '<path class="es-s" d="M80 40L84 30H96L100 40" stroke-width="2" stroke-linejoin="round"/>' +
      '<circle class="es-s" cx="90" cy="70" r="30" stroke-width="2"/>' +
      '<g>' + anT('rotate', '0 90 70;360 90 70', '', 5) +
        '<path class="es-l" d="M90 46V94M66 70H114" stroke-width="1.6" stroke-linecap="round"/>' +
        '<ellipse class="es-af" cx="90" cy="54" rx="3.4" ry="4.8"/>' +
        '<ellipse class="es-af" cx="106" cy="76" rx="3.4" ry="4.8" transform="rotate(60 106 76)"/>' +
        '<ellipse class="es-af" cx="78" cy="82" rx="3.4" ry="4.8" transform="rotate(-50 78 82)"/>' +
      '</g>' +
      '<path class="es-s" d="M68 96L62 128M112 96L118 128M50 128H130" stroke-width="2" stroke-linecap="round"/>' +
      '<path class="es-flame" d="M80 118c-4-5 0-9 2-12c1 4 4 6 2 12z">' + an('opacity', '1;0.45;1', '', 0.9) + '</path>' +
      '<path class="es-flame" d="M89 119c-5-6 0-11 2-15c1 5 5 8 2 15z">' + an('opacity', '0.5;1;0.5', '', 1.1) + '</path>' +
      '<path class="es-flame" d="M98 118c-4-5 0-9 2-12c1 4 4 6 2 12z">' + an('opacity', '1;0.55;1', '', 0.8) + '</path>');
  },
  // Grinders: the crank turns and grounds fall.
  grinder: function () {
    function ground(cx, r, begin) {
      return '<circle class="es-af" cx="' + cx + '" cy="124" r="' + r + '">' +
        an('cy', '122;140', '', 1.2, begin) + an('opacity', '1;0', '', 1.2, begin) + '</circle>';
    }
    return esSvg(
      '<rect class="es-s" x="72" y="62" width="36" height="58" rx="5" stroke-width="2"/>' +
      '<rect class="es-s" x="68" y="52" width="44" height="10" rx="3" stroke-width="2"/>' +
      '<path class="es-s" d="M90 52V44" stroke-width="2" stroke-linecap="round"/>' +
      '<g transform="translate(90 44) scale(1 0.38)"><g>' + anT('rotate', '0;360', '', 2.6) +
        '<path class="es-s" d="M0 0H34" stroke-width="2.4" stroke-linecap="round"/>' +
        '<circle class="es-af" cx="36" cy="0" r="6"/></g></g>' +
      '<path class="es-l" d="M80 76H100M80 84H100" stroke-width="1.6" stroke-linecap="round"/>' +
      ground(88, 1.8, 0) + ground(92, 1.5, 0.4) + ground(90, 1.6, 0.8) +
      '<path class="es-s" d="M74 144Q90 136 106 144" stroke-width="1.6" stroke-linecap="round"/>');
  },
  // Methods: a kettle pours into a dripper, which drips.
  method: function () {
    return esSvg(
      '<path class="es-s" d="M18 14L40 20" stroke-width="3" stroke-linecap="round"/>' +
      '<path class="es-water" d="M40 20Q72 22 88 62" stroke-width="2.4" stroke-linecap="round" stroke-dasharray="7 6">' +
        an('stroke-dashoffset', '0;-26', '', 0.8) + '</path>' +
      '<path class="es-s" d="M50 50H130" stroke-width="2" stroke-linecap="round"/>' +
      '<path class="es-s" d="M58 50L80 94H100L122 50" stroke-width="2" stroke-linejoin="round"/>' +
      '<path class="es-s" d="M84 94V102H96V94" stroke-width="2" stroke-linejoin="round"/>' +
      '<path class="es-af" d="M90 104C93 108 94 110 94 112A4 4 0 0 1 86 112C86 110 87 108 90 104Z">' +
        anT('translate', '0 -4;0 0;0 26;0 26', '0;0.3;0.6;1', 1.8) + an('opacity', '0;1;1;0;0', '0;0.25;0.55;0.6;1', 1.8) + '</path>' +
      '<path class="es-l" d="M66 140H114" stroke-width="2" stroke-linecap="round"/>');
  },
  // Recipe styles: a step schedule fills in, one step at a time.
  style: function () {
    function node(cy, at) {
      return '<circle class="es-s es-bg" cx="60" cy="' + cy + '" r="6" stroke-width="2"/>' +
        '<circle class="es-a es-bg" cx="60" cy="' + cy + '" r="6" stroke-width="2" opacity="0">' +
          an('opacity', '0;0;1;1;0', '0;' + at + ';' + (at + 0.02) + ';0.9;1', 4) + '</circle>';
    }
    return esSvg(
      '<path class="es-l" d="M60 30V122" stroke-width="2" stroke-linecap="round"/>' +
      '<path class="es-a" d="M60 30V122" stroke-width="2" stroke-linecap="round" stroke-dasharray="92" stroke-dashoffset="92">' +
        an('stroke-dashoffset', '92;0;0;92', '0;0.7;0.9;1', 4) + '</path>' +
      '<circle class="es-a es-bg" cx="60" cy="30" r="6" stroke-width="2"/>' +
      node(60, 0.22) + node(90, 0.45) + node(120, 0.68) +
      '<rect class="es-lf" x="76" y="26" width="58" height="8" rx="4"/>' +
      '<rect class="es-lf" x="76" y="56" width="44" height="8" rx="4"/>' +
      '<rect class="es-lf" x="76" y="86" width="52" height="8" rx="4"/>' +
      '<rect class="es-lf" x="76" y="116" width="38" height="8" rx="4"/>' +
      '<rect class="es-af" x="140" y="26" width="18" height="8" rx="4" opacity="0.22"/>' +
      '<rect class="es-af" x="140" y="56" width="18" height="8" rx="4" opacity="0.22"/>' +
      '<rect class="es-af" x="140" y="86" width="18" height="8" rx="4" opacity="0.22"/>');
  },
  // A search that found nothing: a magnifier wanders over empty rows.
  search: function () {
    return esSvg(
      '<rect class="es-d" x="28" y="22" width="124" height="26" rx="13" stroke-width="1.8" stroke-dasharray="4 5"/>' +
      '<rect class="es-d" x="28" y="58" width="124" height="26" rx="13" stroke-width="1.8" stroke-dasharray="4 5"/>' +
      '<rect class="es-d" x="28" y="94" width="124" height="26" rx="13" stroke-width="1.8" stroke-dasharray="4 5"/>' +
      '<g transform="translate(62 62)"><g>' +
        esMove('<animateMotion dur="5s" repeatCount="indefinite" path="M0 0C18 -26 46 -26 56 0S38 26 18 12S-6 -6 0 0"/>') +
        '<circle class="es-a es-lens" cx="0" cy="0" r="17" stroke-width="2.2"/>' +
        '<path class="es-a" d="M12 12L24 24" stroke-width="3.2" stroke-linecap="round"/>' +
        '<path class="es-a" d="M-7 -6a9 9 0 0 1 8-4" stroke-width="1.6" stroke-linecap="round" opacity="0.6"/>' +
      '</g></g>', 140);
  },
  // A recipe that isn't there: the cup lifts away and leaves its ring.
  ring: function () {
    return esSvg(
      '<path class="es-l" d="M28 134H152" stroke-width="2" stroke-linecap="round"/>' +
      '<ellipse class="es-stain" cx="90" cy="122" rx="30" ry="7" stroke-width="3" stroke-dasharray="120 10 30 8" stroke-linecap="round"/>' +
      '<circle class="es-stainf" cx="128" cy="127" r="2"/><circle class="es-stainf" cx="54" cy="118" r="1.4"/>' +
      '<g>' + anT('translate', '0 0;0 0;0 -28;0 -28;0 0', '0;0.25;0.45;0.8;1', 4.6) +
        an('opacity', '1;1;0;0;1', '0;0.28;0.45;0.82;1', 4.6) +
        '<path class="es-s es-bg" d="M62 72H118V98Q118 120 96 120H84Q62 120 62 98Z" stroke-width="2" stroke-linejoin="round"/>' +
        '<path class="es-s" d="M118 80Q132 80 132 90Q132 100 118 100" stroke-width="2" stroke-linecap="round"/>' +
        '<path class="es-a" d="M80 62q-4-7 0-14q4-7 0-14" stroke-width="1.6" stroke-linecap="round">' + an('opacity', '0.2;0.9;0.2', '', 2.3) + '</path>' +
        '<path class="es-a" d="M100 62q-4-7 0-14q4-7 0-14" stroke-width="1.6" stroke-linecap="round">' + an('opacity', '0.9;0.2;0.9', '', 2.3) + '</path>' +
      '</g>');
  }
};

function emptyState(o) {
  return '<div class="es' + (o.cls ? ' ' + o.cls : '') + '">' + o.art +
    '<h2 class="es-title">' + esc(o.title) + '</h2>' +
    '<p class="es-copy">' + esc(o.copy) + '</p>' +
    (o.actions ? '<div class="es-actions">' + o.actions + '</div>' : '') +
  '</div>';
}

// "Origami, “geisha” and 2 filters" — whatever is narrowing the list.
function homeNoMatchCopy(total) {
  var parts = [];
  if (filters.kind) parts.push(filters.kind);
  if (filters.q && filters.q.trim()) parts.push('“' + filters.q.trim() + '”');
  var n = moreFiltersCount() + (filters.fav ? 1 : 0);
  if (n) parts.push(n === 1 ? t('1 filter') : tf('{n} filters', { n: n }));
  var what = parts.length > 1
    ? parts.slice(0, -1).join(', ') + ' ' + t('and') + ' ' + parts[parts.length - 1]
    : parts[0] || '';
  return tf('No recipe matches {what}. Clear the filters to see all {n}.', { what: what, n: total });
}

var LIBRARY_EMPTY = {
  roaster: ['No roasters yet', 'Add the roasters you buy from. Each coffee points to one, so a roaster’s whole shelf stays together.'],
  coffee: ['No coffees yet', 'Add a bag and every recipe can say which coffee was in the cup.'],
  grinder: ['No grinders yet', 'Add the grinder you use, so each recipe can say where to set it.'],
  method: ['No methods yet', 'Add your dripper, press or pot. Its type picks the drawing the timer brews with.'],
  style: ['No recipe styles yet', 'Write a pour schedule once — times and water — and every recipe on it follows.']
};

/* ---- home ---- */

// Cupform v3.1's Combobox: "Select for a list that outgrew a list. Typing
// filters the options; the field still resolves to exactly one value."
// One generic builder covers all five entity filters — coffee, roaster,
// grinder, method, style — since they all resolve a recipe field to one
// picked id the same way; only how a recipe is matched to an option
// differs (recipes carry a roasterId only indirectly, via their coffee).
function comboLabel(type) {
  return t('All ' + (type === 'roaster' ? 'roasters' : ENTITIES[type].plural.toLowerCase()));
}
function comboMatch(type, r, id) {
  return type === 'roaster' ? roasterIdOf(r) === id : r[ENTITIES[type].ref] === id;
}
function comboOptions(type) {
  var list = coll(type).slice().sort(function (a, b) { return a.name.localeCompare(b.name); });
  var out = [{ id: '', name: comboLabel(type), count: state.recipes.length }];
  // Everything is listed, including entries nothing is filed under yet.
  // Hiding those made sense on the chip rail this replaced, where space was
  // the constraint — but in a list you search, a style you just added
  // simply being absent reads as the search being broken.
  list.forEach(function (e) {
    var n = state.recipes.filter(function (r) { return comboMatch(type, r, e.id); }).length;
    out.push({ id: e.id, name: e.name, count: n });
  });
  return out;
}

function comboListHTML(type) {
  var term = comboQuery.trim().toLowerCase();
  var opts = comboOptions(type);
  var shown = term ? opts.filter(function (o) { return o.name.toLowerCase().indexOf(term) !== -1; }) : opts;
  var html = '<div class="combo-list" role="listbox" aria-label="' + esc(t(ENTITIES[type].label)) + '">';
  if (!shown.length) {
    html += '<div class="combo-empty">' + esc(t('Nothing matches') + ' “' + comboQuery.trim() + '”') + '</div>';
  } else {
    shown.forEach(function (o) {
      var on = (filterTarget[type] || '') === o.id;
      html += '<div class="combo-opt' + (on ? ' on' : '') + (o.id && !o.count ? ' is-empty' : '') + '" role="option" aria-selected="' + on +
        '" data-action="combo-pick" data-type="' + type + '" data-id="' + esc(o.id) + '">' +
        '<span class="combo-opt-label">' + esc(o.name) + '</span>' +
        (o.id ? '<span class="combo-opt-meta">' + o.count + '</span>' : '') +
        (on ? ICON.check : '') +
      '</div>';
    });
  }
  return html + '</div>';
}

function comboHTML(type) {
  var isOpen = openCombo === type;
  var current = filterTarget[type] ? findIn(type, filterTarget[type]) : null;
  var shown = isOpen ? comboQuery : (current ? current.name : '');
  return '<div class="combo' + (filterTarget[type] ? ' on' : '') + '">' +
    '<div class="combo-field' + (isOpen ? ' open' : '') + '">' +
      ICON[COMBO_ICON[type]] +
      '<input id="f-combo-' + type + '" class="combo-input" role="combobox" aria-haspopup="listbox" ' +
        'aria-expanded="' + isOpen + '" aria-label="' + esc(t('Filter by ' + ENTITIES[type].label.toLowerCase())) + '" autocomplete="off" ' +
        'placeholder="' + esc(comboLabel(type)) + '" value="' + esc(shown) + '" />' +
      (isOpen && comboQuery ? '<button class="combo-clear" data-action="combo-clear" aria-label="' + esc(t('Clear search')) + '">' +
        ICON.close + '</button>' : '') +
      '<button class="combo-toggle" data-action="combo-toggle" data-type="' + type + '" aria-label="' +
        esc(t('Show all ' + ENTITIES[type].plural.toLowerCase())) + '">' + ICON.chevDown + '</button>' +
    '</div>' +
    (isOpen ? comboListHTML(type) : '') +
  '</div>';
}

/* The last recipe you opened, for the home screen to hand back — the
   same on every device. It lives in the library's settings, so it syncs
   like everything else, and is written only when you open a different
   recipe from last time: browsing one recipe again, or the page simply
   repainting, writes nothing. Since libraries are stored one item per
   document that write is one small settings document, not the whole
   library. A copy from before it synced, kept in this browser, is still
   read once there is nothing in the library yet. */
var SEEN_KEY = 'brewLastSeen';

function markSeen(id) {
  if (!state || (state.lastSeen && state.lastSeen.id === id)) return;
  state.lastSeen = { id: id, at: Date.now() };
  save({ keepPristine: true });
}

function lastSeen() {
  var v = state && state.lastSeen;
  if (!v || !v.id) {
    try { v = JSON.parse(localStorage.getItem(SEEN_KEY) || 'null'); } catch (e) { v = null; }
  }
  if (!v || !v.id) return null;
  // The recipe may have been deleted since.
  var r = recipeById(v.id);
  return r ? { recipe: r, at: v.at } : null;
}

// Coarse on purpose: "3 days ago" is what you want to know here, not a
// timestamp. Anything past a fortnight stops counting and gives a date.
function agoLabel(ms) {
  var mins = Math.floor((Date.now() - ms) / 60000);
  if (mins < 2) return t('just now');
  if (mins < 60) return mins + ' ' + t('min ago');
  var hrs = Math.floor(mins / 60);
  if (hrs < 24) return hrs + ' ' + t(hrs === 1 ? 'hour ago' : 'hours ago');
  var days = Math.floor(hrs / 24);
  if (days === 1) return t('yesterday');
  if (days < 15) return days + ' ' + t('days ago');
  return new Date(ms).toLocaleDateString(locale());
}

function greetingKey() {
  var h = new Date().getHours();
  if (h < 12) return 'Morning';
  if (h < 18) return 'Afternoon';
  return 'Evening';
}


/* The methods you actually brew with, most-used first — a shortcut past
   the full combo below.



/* Repaints whichever surface owns the comboboxes right now. */
/* Which view was last painted. Entrance animations are gated on this:
   arriving at home should animate, but renderHome() also runs on every
   search keystroke and every filter change, and replaying the whole page
   under the caret each time you type is unusable. */
function repaintFilters() {
  if (filterTarget === filters) renderHome();
  else renderModals();
  if (openCombo) liftOpenCombo();
  else if (phoneWidth.matches) dropLift();
}

/* On a phone the Filters page's open dropdown moves up under the floating
   head, with its list given the rest of the screen — the same as the
   recipe form's dropdowns. The page is rebuilt on every keystroke, so this
   runs after each repaint; once the field is in place it moves nothing. */
function liftOpenCombo() {
  if (!openCombo || !phoneWidth.matches) return;
  var input = document.getElementById('f-combo-' + openCombo);
  var scroller = input && input.closest('.sheet-body');
  if (!scroller) return;
  var list = input.closest('.combo').querySelector('.combo-list');
  var below = liftField(scroller, input.closest('.field') || input, input.closest('.combo-field') || input, list);
  if (list) list.style.maxHeight = Math.max(160, below) + 'px';
}

/* ---- filters page ----
   Was an inline group that expanded under the search bar and applied
   every change to the list as you made it. As a page it commits instead:
   changes land in a draft, the button counts what they would leave you
   with, and nothing reaches the list until Apply. Search is not part of
   it — typing a query is inherently live, and it stays on the home bar. */
function openFilters() {
  var m = {
    draft: {
      q: filters.q,
      coffee: filters.coffee, roaster: filters.roaster, grinder: filters.grinder,
      method: filters.method, style: filters.style,
      fav: filters.fav, sort: filters.sort, kind: filters.kind
    },
    onClose: function () { filterTarget = filters; openCombo = null; comboQuery = ''; },
    render: function () {
      filterTarget = m.draft;
      var n = visibleRecipes(m.draft).length;
      var touched = m.draft.coffee || m.draft.roaster || m.draft.grinder ||
        m.draft.method || m.draft.style || m.draft.fav || m.draft.sort !== 'new';

      var body =
        '<div class="filter-page">' +
          '<button class="pill-toggle' + (m.draft.fav ? ' on' : '') + '" data-action="filters-toggle-fav">' +
            ICON.star + esc(t('Favourites only')) + '</button>' +
          '<div class="field"><label>' + esc(t('Coffee')) + '</label>' + comboHTML('coffee') + '</div>' +
          '<div class="field"><label>' + esc(t('Roaster')) + '</label>' + comboHTML('roaster') + '</div>' +
          '<div class="field"><label>' + esc(t('Grinder')) + '</label>' + comboHTML('grinder') + '</div>' +
          '<div class="field"><label>' + esc(t('Brewing method')) + '</label>' + comboHTML('method') + '</div>' +
          '<div class="field"><label>' + esc(t('Recipe style')) + '</label>' + comboHTML('style') + '</div>' +
          '<div class="field"><label for="f-sort">' + esc(t('Sort')) + '</label>' +
            '<select class="inp" id="f-sort" data-filter="sort" data-pick>' +
              '<option value="new"' + (m.draft.sort === 'new' ? ' selected' : '') + '>' + esc(t('Newest first')) + '</option>' +
              '<option value="old"' + (m.draft.sort === 'old' ? ' selected' : '') + '>' + esc(t('Oldest first')) + '</option>' +
              '<option value="rating"' + (m.draft.sort === 'rating' ? ' selected' : '') + '>' + esc(t('Top rated')) + '</option>' +
              '<option value="coffee"' + (m.draft.sort === 'coffee' ? ' selected' : '') + '>' + esc(t('A–Z')) + '</option>' +
            '</select></div>' +
        '</div>';

      var foot =
        (touched ? '<button class="btn btn-quiet filters-clear" data-action="filters-clear-draft">' +
          esc(t('Clear')) + '</button>' : '') +
        '<button class="btn btn-ghost" data-action="close-modal">' + esc(t('Cancel')) + '</button>' +
        '<button class="btn btn-primary" data-action="filters-apply"' + (n ? '' : ' disabled') + '>' +
          esc(n ? t('Show') + ' ' + n + ' ' + tPlural(n, 'recipe', 'recipes') : t('No matches')) +
        '</button>';

      // Sort wears the same dropdown as the five above, without the search.
      var el = sheet({ title: t('Filters'), body: body, foot: foot, narrow: true });
      enhanceSelects(el);
      return el;
    }
  };
  openModal(m);
}

/* ---- home (F4) ----
   A header, the method-type tabs, a carousel that opens on the recipe you
   were last looking at, the search pill, and every recipe as a row. */

/* One tab per brewer — V60, Origami, Espresso… — most used first, so the
   tabs follow the library rather than a fixed list. Methods that only
   differ by a detail after a dash or in brackets ("Espresso — DEX
   basket", "Espresso — 3Bomber (18g basket)") share their brewer's tab. */
function brewerOf(r) {
  var me = findIn('method', r.methodId);
  return me ? me.name.split(/\s+[—–-]\s+|\s*\(/)[0].trim() : '';
}

function kindTabsHTML() {
  var counts = {}, firstMethod = {};
  state.recipes.forEach(function (r) {
    var b = brewerOf(r);
    if (b) {
      counts[b] = (counts[b] || 0) + 1;
      if (!firstMethod[b]) firstMethod[b] = findIn('method', r.methodId);
    }
  });
  var names = Object.keys(counts).sort(function (a, b) { return counts[b] - counts[a]; });
  if (names.length < 2) return '';
  function tab(value, label) {
    var on = (filters.kind || '') === value;
    return '<button type="button" role="tab" aria-selected="' + on + '" class="ktab' + (on ? ' on' : '') +
      '" data-action="pick-kind" data-kind="' + esc(value) + '">' +
      (value ? brewerIcon(firstMethod[value]) : '') + '<span>' + esc(label) + '</span></button>';
  }
  return '<div class="ktabs-glass glass" data-glass="5"><div class="ktabs" role="tablist" aria-label="' + esc(t('Method')) + '">' +
    tab('', t('All')) + names.map(function (n) { return tab(n, n); }).join('') + '</div></div>';
}

function monogram(r) {
  var me = findIn('method', r.methodId);
  var letters = ((me && me.name) || titleOf(r)).replace(/[^A-Za-zÀ-ÿ0-9]/g, '');
  return letters.slice(0, 2).toUpperCase() || '·';
}

function slideHTML(r) {
  var grind = grindText(r);
  var roaster = roasterOf(r);
  var style = nameOf('style', r.styleId);
  var plan = timerPlan(r);
  var hasWater = r.water !== '' && r.water != null;
  return '<div class="slide">' +
    '<a class="slide-link" href="#/r/' + encodeURIComponent(r.id) + '" aria-label="' + esc(t('Open') + ' ' + titleOf(r)) + '"></a>' +
    '<div class="slide-body">' +
      '<div class="slide-top">' +
        '<div class="slide-name">' +
          '<span class="nm">' + esc(titleOf(r)) + '</span>' +
          '<span class="mt">' + esc([roaster, style].filter(Boolean).join(' · ')) + '</span>' +
        '</div>' +
        '<span class="slide-method">' + brewerIcon(findIn('method', r.methodId)) + '<span>' + esc(nameOf('method', r.methodId)) + '</span></span>' +
      '</div>' +
      '<div class="slide-foot">' +
        '<div class="slide-stats">' +
        '<div class="slide-nums">' +
          '<span><b>' + num(r.dose) + 'g</b><i>' + esc(t('coffee')) + '</i></span>' +
          (hasWater
            ? '<span><b>' + num(r.water) + 'g</b><i>' + esc(t('water')) + '</i></span>'
            : (r.brewTime ? '<span><b>' + esc(String(r.brewTime).replace('~', '')) + '</b><i>' + esc(t('shot')) + '</i></span>' : '')) +
        '</div>' +
        (grind ? '<div class="slide-grind">' + ICON.grinder + '<span>' + esc(grind) + '</span></div>' : '') +
        '</div>' +
        (plan
          ? '<button type="button" class="slide-brew" data-action="timer" data-id="' + esc(r.id) + '" aria-label="' +
              esc(t('Brew') + ' ' + titleOf(r)) + '">' + ICON.play + '</button>'
          : '<span class="slide-open" aria-hidden="true">' + ICON.chevRight + '</span>') +
      '</div>' +
    '</div>' +
  '</div>';
}

/* Opens on the recipe you last looked at, then the newest additions. */
function carouselHTML() {
  var seen = lastSeen();
  var first = seen ? seen.recipe : null;
  var recent = state.recipes.slice()
    .sort(function (a, b) { return (b.createdAt || 0) - (a.createdAt || 0); })
    .filter(function (r) { return !first || r.id !== first.id; })
    .slice(0, first ? 4 : 5);
  var slides = (first ? [slideHTML(first)] : []).concat(recent.map(slideHTML));
  if (!slides.length) return '';
  var dots = '';
  for (var i = 0; i < slides.length; i++) dots += '<span class="dot' + (i === 0 ? ' on' : '') + '"></span>';
  return '<div class="home-sec home-sec-recent"><span class="home-sec-t">' + esc(t('Recent')) + '</span></div>' +
    '<div class="carousel" id="homeCarousel">' + slides.join('') + '</div>' +
    (slides.length > 1 ? '<div class="carousel-dots" aria-hidden="true">' + dots + '</div>' : '');
}

// The grinder and its setting in one line: "KINGrinder · 1 turn + 55 clicks".
function grindText(r) {
  var gr = findIn('grinder', r.grinderId);
  return [gr ? gr.name : '', r.grindSize || ''].filter(Boolean).join(' · ');
}

/* Every recipe as a card: name and where it comes from on top, then a
   strip of the three numbers you set before brewing — coffee, water (or
   the shot time) and the grind, under the grinder's name. */
function homeRowHTML(r) {
  var roaster = roasterOf(r);
  var gr = findIn('grinder', r.grinderId);
  function cell(kind, v, k) {
    return '<span class="hc-cell is-' + kind + '"><span class="v">' + v + '</span>' +
      '<span class="k">' + esc(k) + '</span></span>';
  }
  var cells = '';
  if (r.dose !== '' && r.dose != null) cells += cell('coffee', num(r.dose) + 'g', t('Coffee'));
  if (r.water !== '' && r.water != null) cells += cell('water', num(r.water) + 'g', t('Water'));
  else if (r.brewTime) cells += cell('water', esc(String(r.brewTime).replace('~', '')), t('Shot'));
  if (r.grindSize) cells += cell('grind', esc(r.grindSize), gr ? gr.name : t('Grind'));
  return '<a class="hcard" href="#/r/' + encodeURIComponent(r.id) + '">' +
    '<span class="hc-top">' +
      '<span class="hc-ico">' + brewerIcon(findIn('method', r.methodId)) + '</span>' +
      '<span class="hc-txt"><span class="nm">' + esc(titleOf(r)) + '</span>' +
        '<span class="mt">' + esc([nameOf('method', r.methodId), roaster].filter(Boolean).join(' · ')) + '</span></span>' +
      (r.fav ? '<span class="hc-side"><span class="hc-fav" aria-label="' + esc(t('Favourite')) + '">' + iconStar(true) + '</span></span>' : '') +
    '</span>' +
    (cells ? '<span class="hc-strip">' + cells + '</span>' : '') +
  '</a>';
}

function renderHome(entering) {
  // Only the router passes this. Every other caller — a keystroke in the
  // search field, a tab, applying filters — repaints without replaying
  // the page's entrance under the caret.
  view.classList.toggle('view-enter', entering === true);
  var list = visibleRecipes();
  var total = state.recipes.length;
  // The carousel is for picking up where you were; while you are hunting
  // for something else it only pushes the results down.
  var hunting = filtersActive();

  var name = (currentUser && currentUser.displayName || '').split(' ')[0];
  var photo = currentUser && currentUser.photoURL;
  var letter = (name || (currentUser && currentUser.email) || '?').trim().charAt(0).toUpperCase();

  var html = '<div class="home">' +
    '<header class="home-head">' +
      '<div class="home-title">' +
        '<span class="home-day">' + esc(new Date().toLocaleDateString(locale(),
          { weekday: 'long', day: 'numeric', month: 'long' })) + '</span>' +
        '<h1><svg class="brand-mark home-bean" viewBox="0 0 24 24" aria-hidden="true">' +
          '<g transform="rotate(-28 12 12)"><ellipse cx="12" cy="12" rx="6.4" ry="9.4"/>' +
          '<path d="M12 4.4c-2 2.5-2 5 0 7.6s2 5.1 0 7.6"/></g></svg>' +
          '<span>' + esc(t('Brew Library')) + '</span></h1>' +
      '</div>' +
      '<a class="home-av" href="#/account" aria-label="' + esc(t('Account')) + '">' +
        (photo ? '<img src="' + esc(photo) + '" alt="" />' : '<span>' + esc(letter) + '</span>') +
      '</a>' +
    '</header>' +
    kindTabsHTML() +
    (hunting ? '' : carouselHTML());

  var moreCount = moreFiltersCount() + (filters.fav ? 1 : 0);
  html += '<div class="home-search">' +
      '<label class="search-pill">' + ICON.search +
        '<input id="q" type="search" placeholder="' + esc(t('Search') + ' ' + total + ' ' + tPlural(total, 'recipe', 'recipes')) +
          '" value="' + esc(filters.q) + '" aria-label="' + esc(t('Search recipes')) + '" />' +
      '</label>' +
      '<button type="button" class="search-filter' + (moreCount ? ' on' : '') + '" data-action="filters-open" aria-label="' +
        esc(t('Filters')) + (moreCount ? ' (' + moreCount + ')' : '') + '">' + ICON.sliders +
        (moreCount ? '<span class="search-badge">' + moreCount + '</span>' : '') +
      '</button>' +
    '</div>';

  html += '<div class="home-sec">' +
      '<span class="home-sec-t">' + esc(t(hunting || filters.kind ? 'Matching recipes' : 'All recipes')) + '</span>' +
      (hunting || filters.kind
        ? '<button type="button" class="home-sec-a" data-action="clear-filters">' + esc(t('Clear')) + ' · ' + list.length + '/' + total + '</button>'
        : '<span class="home-sec-n">' + total + '</span>') +
    '</div>';

  if (!list.length) {
    html += total
      ? emptyState({ art: ES_ART.sieve(), title: t('Nothing in the cup'), copy: homeNoMatchCopy(total),
          actions: '<button class="btn es-btn es-btn-quiet" data-action="clear-filters">' + esc(t('Clear filters')) + '</button>' +
            '<button class="es-link" data-action="filters-open">' + esc(t('Edit filters')) + '</button>' })
      : emptyState({ art: ES_ART.drip(), title: t('No recipes yet'),
          copy: t('Add your first brew — the coffee, the gear and how you pour it. The cup is waiting.'),
          actions: '<button class="btn btn-primary es-btn" data-action="new-recipe">' + ICON.plus + esc(t('Add recipe')) + '</button>' +
            '<button class="es-link" data-action="import">' + esc(t('Import a library')) + '</button>' });
  } else {
    html += '<div class="hrows hcards">' + list.map(homeRowHTML).join('') + '</div>';
  }

  view.innerHTML = html + '</div>';
  tabsLens(view.querySelector('.ktabs'));
  glassAll(view);
}



/* ---- detail ---- */

function timelineHTML(steps) {
  var running = 0;
  return steps.map(function (s) {
    var w = Number(s.water) || 0;
    running += w;
    return '<li class="step">' +
      '<span class="bullet"></span>' +
      '<div class="t">' + esc(s.t || '') + '</div>' +
      '<div class="body"><p>' + esc(t(s.label || '')) + '</p>' +
        (w ? '<div class="w">+' + w + ' g · ' + running + ' g total</div>' : '') +
      '</div></li>';
  }).join('');
}

// Explains why a formula-owned style is showing no pour schedule. Takes either
// a saved recipe or a form draft — both carry styleId/methodId.
function noStepsMessage(r) {
  if (r.styleId === 'st-espresso') {
    return t('Espresso is dialled in by dose, grind and shot time rather than a pour schedule — the numbers above are the recipe.');
  }
  var me = findIn('method', r.methodId);
  return (me ? me.name : t('This method')) + ' ' + t('doesn’t use a pour schedule — nothing to show here.');
}

// Caption under a style-derived schedule. The Hoffmann bloom is 2x the dose, so
// when no dose is recorded the schedule falls back to 15 g — say so rather than
// quietly showing numbers the recipe's own Dose tile doesn't support.
function stepsCaption(r) {
  var styleName = nameOf('style', r.styleId);
  // Every formula (Hoffmann, Tetsu) is scaled purely off the water amount —
  // if none is recorded, say so rather than quietly assuming one.
  if (!Number(r.water)) {
    var assumedDose = Number(r.dose) || 15;
    return 'Follows the ' + styleName + ' formula. No water recorded, so it assumes ' +
      (assumedDose * 16) + ' g (1:16 at ' + assumedDose + ' g dose) — set a water amount to make it exact.';
  }
  return 'Follows the ' + styleName + ' formula, scaled to this dose and water.';
}

// Steps a user-authored style defines for itself, via the style form's step
// builder. Built-in formula styles compute theirs instead and never store any.
function styleSteps(styleId) {
  var st = findIn('style', styleId);
  if (!st || !st.steps) return [];
  return withStepWater(st.steps.filter(function (s) { return s.t || s.label; }));
}

// Older steps carry their amounts only in words: "Bloom to 60 g", "Pour to
// 200 g total". Those are running targets, so each step adds the difference
// from the one before. Steps that already say how much they add keep it.
function withStepWater(steps) {
  var run = 0;
  return steps.map(function (s) {
    var w = Number(s.water) || 0;
    if (!w) {
      var m = String(s.label || '').match(/\b(?:to|at[eé])\s+(\d+(?:[.,]\d+)?)\s*g\b/i);
      var to = m ? Number(m[1].replace(',', '.')) : 0;
      if (to > run) {
        w = to - run;
        run = to;
        return Object.assign({}, s, { water: w });
      }
    }
    run += w;
    return s;
  });
}

// A style's amounts are written for one brew size, and a recipe on it may be
// bigger or smaller — so the pours scale to the recipe's water, the same way
// the built-in formulas do. Rounded on the running total, so the last pour
// lands exactly on the recipe's water.
function scaleSteps(steps, water) {
  var total = steps.reduce(function (a, s) { return a + (Number(s.water) || 0); }, 0);
  water = Number(water) || 0;
  if (!total || !water || total === water) return steps;
  var k = water / total, run = 0, done = 0;
  return steps.map(function (s) {
    var w = Number(s.water) || 0;
    if (!w) return s;
    run += w;
    var to = Math.round(run * k), add = to - done;
    done = to;
    return Object.assign({}, s, { water: add });
  });
}

// True when the style itself owns the schedule — either a built-in formula or
// hand-built steps. Recipes on such a style don't store steps of their own.
function styleProvidesSteps(styleId) {
  return hasFormula(styleId) || styleSteps(styleId).length > 0;
}

// Pouring steps follow the recipe *style*, in priority order: a built-in
// formula (scaled live to this recipe's dose/water/method), then steps the
// style defines itself. Recipes created before styles could carry their own
// steps fall back to the ones stored on the recipe, so nothing already saved
// loses its schedule.
function effectiveSteps(r) {
  if (hasFormula(r.styleId)) {
    var me = findIn('method', r.methodId);
    return preset(r.styleId, r.dose, r.water, me ? me.name : '');
  }
  var own = styleSteps(r.styleId);
  if (own.length) return scaleSteps(own, r.water);
  return withStepWater((r.steps || []).filter(function (s) { return s.label || s.water || s.t; }));
}

/* One stat tile, or nothing at all. An espresso recipe has no water, ratio,
   temperature or time, and rendering those as em-dashes made the four
   emptiest fields the loudest marks on a page whose whole job is to hand
   over the parameters. num() yields an em-dash for a blank value, so that
   is what "empty" means here. */
function bigstat(label, value, unit, style) {
  var v = String(value == null ? '' : value);
  if (!v || v === '—') return '';
  return '<div class="bigstat"><div class="k">' + esc(label) + '</div>' +
    '<div class="v"' + (style ? ' style="' + style + '"' : '') + '>' + v +
    (unit ? '<small>' + esc(unit) + '</small>' : '') + '</div></div>';
}

/* ---- ranking ----
   Which bags, recipes and roasters were actually worth it. Scores live on
   recipes (one cup score each). A coffee's standing pools the scores of
   its recipes, a recipe style's (James Hoffmann V60, Lance Hedrick…)
   pools every brew made with it, and a roaster's pools every recipe of
   every coffee it roasted.

   Only scored recipes count. An unrated recipe is not a zero — it is a
   brew you never got round to judging.

   Pooled scores are weighted by how many ratings stand behind them, so a
   single 5 cannot outrank a long run of 5s and 4s. Each pool is ranked by
   a Bayesian average: its ratings plus RANK_PRIOR imaginary ratings at
   the library's own average.

     score = (sum of ratings + RANK_PRIOR × library average) / (ratings + RANK_PRIOR)

   With few ratings the score leans toward the library's average; as
   ratings pile up it converges on the plain average, which is shown
   beside it. */
var RANK_PRIOR = 2;
var rankTab = 'coffee';

function rankStats() {
  var rated = state.recipes.filter(function (r) { return (r.rating || 0) > 0; });
  var sum = rated.reduce(function (n, r) { return n + r.rating; }, 0);
  return { rated: rated, mean: rated.length ? sum / rated.length : 0 };
}

function rankEntries(kind) {
  var st = rankStats();
  var pools = {};
  st.rated.forEach(function (r) {
    var key = kind === 'roaster' ? roasterIdOf(r) : kind === 'recipe' ? r.styleId : r.coffeeId;
    if (!key) return;
    var p = pools[key] || (pools[key] = { key: key, sum: 0, n: 0, coffees: {}, methods: {} });
    p.sum += r.rating; p.n++; p.coffees[r.coffeeId] = true;
    if (r.methodId) p.methods[r.methodId] = (p.methods[r.methodId] || 0) + 1;
  });
  return Object.keys(pools).map(function (key) {
    var p = pools[key], e = { n: p.n, avg: p.sum / p.n,
      score: (p.sum + RANK_PRIOR * st.mean) / (p.n + RANK_PRIOR) };
    if (kind === 'recipe') {
      // A recipe style — James Hoffmann V60, Lance Hedrick… — across every
      // coffee brewed with it, drawn with the brewer it is used on most.
      var sty = findIn('style', key);
      var mids = Object.keys(p.methods).sort(function (a, b) { return p.methods[b] - p.methods[a]; });
      var ncs = Object.keys(p.coffees).length;
      e.name = sty ? sty.name : '—';
      e.icon = brewerIcon(findIn('method', mids[0]));
      e.sub = [sty && sty.author && sty.name.indexOf(sty.author) < 0 ? sty.author : '',
        ncs + ' ' + tPlural(ncs, 'coffee', 'coffees')].filter(Boolean).join(' · ');
    } else if (kind === 'roaster') {
      var ro = findIn('roaster', key);
      var nc = Object.keys(p.coffees).length;
      e.name = ro ? ro.name : '—';
      e.sub = nc + ' ' + tPlural(nc, 'coffee', 'coffees');
    } else {
      var c = findIn('coffee', key);
      e.name = c ? c.name : '—';
      e.sub = roasterNameOf(c);
    }
    return e;
  }).filter(function (e) { return e.name !== '—'; }).sort(function (a, b) {
    return b.score - a.score || b.n - a.n || a.name.localeCompare(b.name);
  });
}

function rankRowHTML(e, i, kind) {
  var pooled = true;
  var inner =
    '<span class="rk-no' + (i < 3 ? ' is-top' : '') + '">' + (i + 1) + '</span>' +
    (e.icon ? '<span class="rk-ico">' + e.icon + '</span>' : '') +
    '<span class="rk-txt"><span class="nm">' + esc(e.name) + '</span>' +
      '<span class="mt">' + esc([e.sub, pooled ? e.n + ' ' + tPlural(e.n, 'rating', 'ratings') : ''].filter(Boolean).join(' · ')) + '</span>' +
      '<span class="rk-bar" aria-hidden="true"><i style="width:' + (e.score / 5 * 100).toFixed(1) + '%"></i></span>' +
    '</span>' +
    '<span class="rk-score"><span class="v">' + e.score.toFixed(1) + '</span>' +
      (pooled && Math.abs(e.avg - e.score) >= 0.05
        ? '<span class="k">' + esc(t('avg')) + ' ' + e.avg.toFixed(1) + '</span>'
        : (pooled ? '' : '<span class="k">' + stars(e.score) + '</span>')) +
    '</span>';
  return e.href
    ? '<a class="rk-row" href="' + e.href + '">' + inner + '</a>'
    : '<div class="rk-row">' + inner + '</div>';
}

// The top-scored recipe, ready to brew again.
function rankHeroHTML() {
  var best = rankStats().rated.slice().sort(function (a, b) {
    return b.rating - a.rating || (b.createdAt || 0) - (a.createdAt || 0);
  })[0];
  if (!best) return '';
  var me = findIn('method', best.methodId), st = findIn('style', best.styleId);
  var hasWater = best.water !== '' && best.water != null;
  return '<section class="rk-hero">' +
    '<div class="rk-hero-top"><span class="rk-hero-k">' + esc(t('Your best cup')) + '</span>' + stars(best.rating) + '</div>' +
    '<a class="rk-hero-nm" href="#/r/' + encodeURIComponent(best.id) + '">' + esc(titleOf(best)) + '</a>' +
    '<span class="rk-hero-mt">' + esc([me ? me.name : '', st ? st.name : '', roasterOf(best)].filter(Boolean).join(' · ')) + '</span>' +
    '<div class="rk-hero-foot">' +
      '<span class="rk-hero-nums">' +
        '<span><b>' + num(best.dose) + 'g</b><i>' + esc(t('coffee')) + '</i></span>' +
        (hasWater ? '<span><b>' + num(best.water) + 'g</b><i>' + esc(t('water')) + '</i></span>' : '') +
      '</span>' +
      (timerPlan(best)
        ? '<button type="button" class="rk-again" data-action="timer" data-id="' + esc(best.id) + '">' + ICON.play + '<span>' + esc(t('Brew again')) + '</span></button>'
        : '') +
    '</div>' +
  '</section>';
}

// Unscored recipes, the one you last opened first, each with beans to
// score it on the spot.
function rankWaitingHTML() {
  var seen = lastSeen();
  var first = seen && seen.recipe && !(seen.recipe.rating > 0) ? seen.recipe : null;
  var rest = state.recipes.filter(function (r) { return !(r.rating > 0) && (!first || r.id !== first.id); })
    .sort(function (a, b) { return (b.createdAt || 0) - (a.createdAt || 0); });
  var list = (first ? [first] : []).concat(rest).slice(0, 6);
  if (!list.length) return '';
  return '<div class="home-sec"><span class="home-sec-t">' + esc(t('Waiting for a score')) + '</span></div>' +
    '<div class="rk-wait">' + list.map(function (r) {
      return '<div class="rk-wcard">' +
        '<a class="nm" href="#/r/' + encodeURIComponent(r.id) + '">' + esc(titleOf(r)) + '</a>' +
        '<span class="mt">' + esc(nameOf('method', r.methodId)) + '</span>' +
        '<div class="rate">' + [1, 2, 3, 4, 5].map(function (n) {
          return '<button type="button" data-action="rate-recipe" data-id="' + esc(r.id) + '" data-v="' + n + '" ' +
            'aria-label="' + esc(t('Rate') + ' ' + titleOf(r) + ' ' + n) + '">' + iconBean(false) + '</button>';
        }).join('') + '</div>' +
      '</div>';
    }).join('') + '</div>';
}

function renderRanking(keepScroll) {
  view.classList.remove('view-enter');
  var tabs = [['coffee', t('Coffees')], ['recipe', t('Recipes')], ['roaster', t('Roasters')]];
  var entries = rankEntries(rankTab);

  var html = '<div class="ranking rk">' +
    '<div class="ranking-head"><h1>' + esc(t('Best in the cup')) + '</h1></div>' +
    rankHeroHTML() +
    '<div class="segs rk-tabs" role="tablist" aria-label="' + esc(t('Rank by')) + '">' +
      tabs.map(function (tb) {
        var on = tb[0] === rankTab;
        return '<button type="button" role="tab" aria-selected="' + on + '" class="seg' + (on ? ' on' : '') + '" ' +
          'data-action="rank-tab" data-tab="' + tb[0] + '">' + esc(tb[1]) + '</button>';
      }).join('') +
    '</div>';

  if (!entries.length) {
    html += emptyState({ art: ES_ART.podium(), title: t('Nothing scored yet'), cls: 'es-rank',
      copy: t('Give a brew a cup score and it takes its place here. Two or three show which bags to buy again.') });
  } else {
    html += '<div class="rk-list">' + entries.map(function (e, i) { return rankRowHTML(e, i, rankTab); }).join('') + '</div>';
    html += '<p class="rk-note">' + esc(t('Scores are weighted by how many ratings stand behind them; the plain average shows when it differs.')) + '</p>';
  }
  html += rankWaitingHTML();

  view.innerHTML = html + '</div>';
  tabsLens(view.querySelector('.rk-tabs'));
  if (!keepScroll) window.scrollTo(0, 0);
}

/* ---- account ----
   Everything that used to hang off the topbar's overflow menu: identity,
   language, the export/import backup hatch, and the two destructive verbs.
   A page rather than a dropdown, because the nav gives it a home now and a
   menu anchored to a bar that no longer exists had nowhere to hang. */
function renderAccount() {
  view.classList.remove('view-enter');
  var name = (currentUser && (currentUser.displayName || '')) || '';
  var email = (currentUser && currentUser.email) || '';
  var initial = (name || email || '?').trim().charAt(0).toUpperCase();
  var photo = currentUser && currentUser.photoURL;

  function langBtn(code, label) {
    return '<button class="seg' + (langChoice === code ? ' on' : '') + '" ' +
      'data-action="set-lang" data-lang="' + code + '">' + esc(label) + '</button>';
  }
  function themeBtn(code, label) {
    return '<button class="seg' + (themeChoice === code ? ' on' : '') + '" ' +
      'data-action="set-theme" data-theme-choice="' + code + '">' + esc(label) + '</button>';
  }
  function row(action, icon, label, meta, danger) {
    return '<button class="acc-row' + (danger ? ' danger' : '') + '" data-action="' + action + '">' +
      icon + '<span class="grow">' + esc(label) + '</span>' +
      (meta ? '<span class="acc-meta">' + esc(meta) + '</span>' : '') + '</button>';
  }

  view.innerHTML = '<div class="account">' +
    '<div class="ranking-head account-head"><h1>' + esc(t('Account')) + '</h1></div>' +
    '<div class="acc-card">' +
      (photo
        ? '<img class="acc-av" src="' + esc(photo) + '" alt="" />'
        : '<div class="acc-av acc-av-letter">' + esc(initial) + '</div>') +
      '<div class="acc-id">' +
        (name ? '<span class="acc-name">' + esc(name) + '</span>' : '') +
        '<span class="acc-email">' + esc(email) + '</span>' +
      '</div>' +
    '</div>' +

    journeyHTML() +

    '<div class="acc-group">' +
      '<div class="section-title">' + esc(t('Language')) + '</div>' +
      '<div class="segs">' +
        langBtn('auto', t('Device')) + langBtn('en', 'English') + langBtn('pt', 'Português') +
      '</div>' +
    '</div>' +

    '<div class="acc-group">' +
      '<div class="section-title">' + esc(t('Appearance')) + '</div>' +
      '<div class="segs">' +
        themeBtn('auto', t('Device')) + themeBtn('dark', t('Dark')) + themeBtn('light', t('Light')) +
      '</div>' +
    '</div>' +

    '<div class="acc-group">' +
      '<div class="section-title">' + esc(t('Backup')) + '</div>' +
      row('export', ICON.download, t('Export data'), '.json') +
      row('import', ICON.upload, t('Import data…')) +
      '<p class="acc-sync"><i></i>' + esc(t('Synced across your signed-in devices.')) + '</p>' +
    '</div>' +

    // The way into the dashboard, for admins only. Hiding it is a
    // courtesy, not the lock: the rules refuse the data to anyone else.
    (adminRole === 'admin'
      ? '<div class="acc-group"><a class="acc-row" href="#/admin">' + ICON.chart +
          '<span class="grow">' + esc(t('Admin dashboard')) + '</span>' + ICON.chevRight + '</a></div>'
      : '') +
    '<div class="acc-group">' +
      row('sign-out', ICON.signout, t('Sign out')) +
      row('reset', ICON.trash, t('Reset library…'), '', true) +
    '</div>' +
  '</div>';
  // A badge's card open means a repaint of this page, not an arrival.
  if (!journey.pop) window.scrollTo(0, 0);
  Array.prototype.forEach.call(view.querySelectorAll('.segs'), function (box) { tabsLens(box); });
  if (journey.pop) placeBadgePop();
}

/* ==========================================================
   Coffee journey — badges and the origins map
   ----------------------------------------------------------
   Both are counted from the library as it stands, so recipes saved
   before this existed count, and nothing needs entering twice.

   Badges, once earned, stay earned: state.badges holds each one with the
   moment it unlocked, and that lives in the library's settings document,
   so it syncs to every device like the rest. Editing or deleting a recipe
   never takes a badge back — the progress shown under a badge does follow
   the recipes as they are now. The first time a library is counted, what
   it already qualifies for unlocks quietly; anything earned after that
   gets the toast, and its pop the first time the profile shows it.

   The map counts recipes by where their beans grew: a coffee's Country
   field, or — for coffees saved before that field — a country its Origin
   names ("Huila, Colombia", "Cerrado Mineiro", "Carmo de Minas - MG").
   ========================================================== */

// [ISO 3166 numeric, English, Portuguese, its names, regions that place it].
// Keys are lower case without accents, matched as whole words.
var ORIGIN_COUNTRIES = [
  ['076', 'Brazil', 'Brasil', ['brasil', 'brazil', 'brasileiro', 'brazilian'],
    ['minas gerais', 'sul de minas', 'cerrado mineiro', 'mantiqueira de minas', 'matas de minas', 'campo das vertentes',
      'chapada diamantina', 'mogiana', 'alta mogiana', 'oeste da bahia', 'espirito santo', 'montanhas do espirito santo',
      'caparao', 'jequitinhonha', 'chapada de minas', 'alto paranaiba', 'zona da mata', 'norte pioneiro', 'sao paulo',
      'bahia', 'parana', 'rondonia', 'goias', 'carmo de minas', 'serra da canastra']],
  ['170', 'Colombia', 'Colômbia', ['colombia', 'colombian', 'colombiano'],
    ['huila', 'narino', 'cauca', 'tolima', 'antioquia', 'quindio', 'caldas', 'santander', 'risaralda', 'sierra nevada']],
  ['231', 'Ethiopia', 'Etiópia', ['ethiopia', 'etiopia', 'ethiopian', 'etiope'],
    ['yirgacheffe', 'yirgacheffee', 'yirgachefe', 'sidamo', 'sidama', 'guji', 'limu', 'harrar', 'harar', 'jimma', 'kaffa', 'gedeo', 'bench maji']],
  ['404', 'Kenya', 'Quênia', ['kenya', 'quenia', 'kenyan', 'queniano'], ['kirinyaga', 'nyeri', 'kiambu', 'muranga', 'embu']],
  ['646', 'Rwanda', 'Ruanda', ['rwanda', 'ruanda'], ['nyamasheke', 'huye', 'gakenke']],
  ['108', 'Burundi', 'Burundi', ['burundi'], ['kayanza', 'ngozi']],
  ['834', 'Tanzania', 'Tanzânia', ['tanzania'], ['kilimanjaro', 'mbeya', 'arusha']],
  ['800', 'Uganda', 'Uganda', ['uganda'], ['mount elgon', 'bugisu', 'rwenzori']],
  ['180', 'DR Congo', 'RD Congo', ['congo', 'drc'], ['kivu']],
  ['454', 'Malawi', 'Malawi', ['malawi', 'malaui'], []],
  ['894', 'Zambia', 'Zâmbia', ['zambia'], []],
  ['716', 'Zimbabwe', 'Zimbábue', ['zimbabwe', 'zimbabue'], []],
  ['120', 'Cameroon', 'Camarões', ['cameroon', 'camaroes'], []],
  ['384', 'Ivory Coast', 'Costa do Marfim', ['ivory coast', 'costa do marfim', 'cote d ivoire'], []],
  ['450', 'Madagascar', 'Madagascar', ['madagascar'], []],
  ['887', 'Yemen', 'Iêmen', ['yemen', 'iemen', 'yemeni'], ['haraz', 'bani matar']],
  ['320', 'Guatemala', 'Guatemala', ['guatemala'], ['antigua', 'huehuetenango', 'atitlan', 'coban', 'acatenango']],
  ['340', 'Honduras', 'Honduras', ['honduras'], ['marcala', 'copan', 'santa barbara']],
  ['188', 'Costa Rica', 'Costa Rica', ['costa rica'], ['tarrazu', 'west valley', 'naranjo', 'tres rios', 'central valley']],
  ['222', 'El Salvador', 'El Salvador', ['el salvador', 'salvador'], ['santa ana', 'apaneca']],
  ['558', 'Nicaragua', 'Nicarágua', ['nicaragua'], ['jinotega', 'matagalpa', 'nueva segovia']],
  ['591', 'Panama', 'Panamá', ['panama'], ['boquete', 'chiriqui', 'volcan']],
  ['484', 'Mexico', 'México', ['mexico', 'mexican'], ['chiapas', 'veracruz', 'oaxaca']],
  ['604', 'Peru', 'Peru', ['peru', 'peruvian', 'peruano'], ['cajamarca', 'cusco', 'puno', 'junin']],
  ['068', 'Bolivia', 'Bolívia', ['bolivia'], ['caranavi', 'yungas']],
  ['218', 'Ecuador', 'Equador', ['ecuador', 'equador'], ['loja', 'pichincha']],
  ['862', 'Venezuela', 'Venezuela', ['venezuela'], []],
  ['388', 'Jamaica', 'Jamaica', ['jamaica'], ['blue mountain']],
  ['214', 'Dominican Republic', 'República Dominicana', ['dominican republic', 'republica dominicana'], []],
  ['192', 'Cuba', 'Cuba', ['cuba'], []],
  ['332', 'Haiti', 'Haiti', ['haiti'], []],
  ['630', 'Puerto Rico', 'Porto Rico', ['puerto rico', 'porto rico'], []],
  ['840', 'United States', 'Estados Unidos', ['usa', 'hawaii', 'havai'], ['kona', 'kau', 'maui']],
  ['360', 'Indonesia', 'Indonésia', ['indonesia'], ['sumatra', 'java', 'sulawesi', 'bali', 'flores', 'aceh', 'gayo', 'toraja', 'mandheling']],
  ['598', 'Papua New Guinea', 'Papua-Nova Guiné', ['papua new guinea', 'papua nova guine', 'png'], []],
  ['626', 'Timor-Leste', 'Timor-Leste', ['timor', 'timor leste', 'east timor'], []],
  ['608', 'Philippines', 'Filipinas', ['philippines', 'filipinas'], []],
  ['704', 'Vietnam', 'Vietnã', ['vietnam', 'vietna', 'viet nam'], ['dalat', 'da lat']],
  ['418', 'Laos', 'Laos', ['laos'], []],
  ['764', 'Thailand', 'Tailândia', ['thailand', 'tailandia'], ['chiang mai', 'chiang rai']],
  ['104', 'Myanmar', 'Mianmar', ['myanmar', 'mianmar', 'burma'], []],
  ['356', 'India', 'Índia', ['india'], ['karnataka', 'chikmagalur', 'kerala']],
  ['524', 'Nepal', 'Nepal', ['nepal'], []],
  ['156', 'China', 'China', ['china'], ['yunnan', 'pu er']],
  ['158', 'Taiwan', 'Taiwan', ['taiwan'], ['alishan']],
  ['036', 'Australia', 'Austrália', ['australia'], []]
];

function originKey(s) {
  return ' ' + String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ').trim() + ' ';
}

// The country an Origin names, as its code, or '' when it names none.
// Country names win over regions, so "Antigua, Guatemala" is Guatemala
// however the region list reads; a Brazilian town given with its state
// ("Carmo de Minas - MG") is Brazil.
function originCountry(text) {
  var n = originKey(text);
  if (!n.trim()) return '';
  function has(keys) {
    for (var i = 0; i < keys.length; i++) if (n.indexOf(' ' + keys[i] + ' ') >= 0) return true;
    return false;
  }
  for (var i = 0; i < ORIGIN_COUNTRIES.length; i++) if (has(ORIGIN_COUNTRIES[i][3])) return ORIGIN_COUNTRIES[i][0];
  if (new RegExp('(^|[\\s,\\-–—/(])(' + BR_STATES + ')\\)?\\s*$').test(String(text).trim())) return '076';
  for (i = 0; i < ORIGIN_COUNTRIES.length; i++) if (has(ORIGIN_COUNTRIES[i][4])) return ORIGIN_COUNTRIES[i][0];
  return '';
}

// A coffee's country: the one picked on the coffee, or the one its origin
// names. 'none' is a deliberate "no country", which the origin doesn't override.
function countryOfCoffee(c) {
  if (!c || c.country === 'none') return '';
  return c.country || originCountry(c.origin);
}

function countryName(code) {
  var row = ORIGIN_COUNTRIES.filter(function (r) { return r[0] === code; })[0];
  return row ? (LANG === 'pt' ? row[2] : row[1]) : code;
}

var BADGES = [
  { id: 'first', name: 'First recipe', motto: 'Brew Library' },
  { id: 'espresso', type: 'Espresso', name: 'Espresso', motto: 'Pressure brew' },
  { id: 'immersion', type: 'Immersion', name: 'Immersion', motto: 'Steep & wait' },
  { id: 'pourover', type: 'Pour over', name: 'Pour over', motto: 'Slow & steady' },
  { id: 'moka', type: 'Moka pot', name: 'Moka', motto: 'On the stove' },
  { id: 'coldbrew', type: 'Cold brew', name: 'Cold brew', motto: 'Twelve hours' },
  { id: 'aeropress', type: 'AeroPress', name: 'AeroPress', motto: 'Plunge & press' },
  { id: 'explorer', name: 'Explorer', motto: 'Two origins' },
  { id: 'pro', name: 'Pro barista', motto: 'Every method' }
];

// What the library adds up to: recipes by kind of method and by country.
function journeyStats(lib) {
  var methods = {}, coffees = {}, out = { recipes: 0, types: {}, countries: {}, noCountry: 0, haveType: {} };
  (lib.methods || []).forEach(function (me) {
    methods[me.id] = me;
    var ty = methodType(me);
    if (ty) out.haveType[ty] = out.haveType[ty] || me.name;
  });
  (lib.coffees || []).forEach(function (c) { coffees[c.id] = c; });
  (lib.recipes || []).forEach(function (r) {
    out.recipes++;
    var ty = methodType(methods[r.methodId]);
    if (ty) out.types[ty] = (out.types[ty] || 0) + 1;
    var c = coffees[r.coffeeId], cc = countryOfCoffee(c);
    if (cc) out.countries[cc] = (out.countries[cc] || 0) + 1;
    else if (c) out.noCountry++;
  });
  return out;
}

function badgeMet(b, s) {
  if (b.id === 'first') return s.recipes > 0;
  if (b.type) return !!s.types[b.type];
  if (b.id === 'pro') return METHOD_TYPES.every(function (ty) { return s.types[ty]; });
  if (b.id === 'explorer') return Object.keys(s.countries).length >= 2;
  return false;
}

/* Adds whatever the library now qualifies for and hasn't been awarded,
   once: an id already in state.badges is never awarded again. Returns the
   badges new to this account. */
function awardBadges(lib, now) {
  var s = journeyStats(lib), first = !lib.badges || typeof lib.badges !== 'object', fresh = [];
  if (first) lib.badges = {};
  BADGES.forEach(function (b) {
    if (lib.badges[b.id] || !badgeMet(b, s)) return;
    lib.badges[b.id] = { at: now, seen: first };
    if (!first) fresh.push(b);
  });
  return { changed: first || fresh.length > 0, fresh: fresh };
}

function checkBadges() {
  if (!state || !currentUser || authPhase !== 'ready') return;
  var res = awardBadges(state, Date.now());
  if (!res.changed) return;
  save({ keepPristine: true });
  if (res.fresh.length === 1) toast(tf('Badge unlocked: {name}', { name: t(res.fresh[0].name) }));
  else if (res.fresh.length) toast(tf('{n} badges unlocked', { n: res.fresh.length }));
}

var BADGE_ART = {
  first: '<rect x="12" y="7" width="24" height="33" rx="3.5"/><path d="M17.5 14h13M17.5 19h9"/>' +
    '<ellipse cx="24" cy="30" rx="5" ry="6.6" transform="rotate(-28 24 30)"/><path d="M21.4 25.4c2.8 2.2 2.4 6.6 5.2 9.2"/>' +
    '<path d="M39.5 6v5M37 8.5h5"/>',
  espresso: '<path d="M7 9h26"/><path d="M10 9v4.5a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V9"/><path d="M28 12h9.5a1.8 1.8 0 0 1 0 3.6H28"/>' +
    '<path d="M16.5 18.5v5.5M21.5 18.5v5.5"/><path d="M10 27h18v3.5a7 7 0 0 1-7 7h-4a7 7 0 0 1-7-7z"/>' +
    '<path d="M28 29h1.8a3.2 3.2 0 0 1 0 6.4H27"/><path d="M7 41h24"/>',
  immersion: '<path d="M23 3.5v21"/><circle cx="23" cy="3.5" r="1.6"/><path d="M12 13h22"/>' +
    '<path d="M14 13v24a2.5 2.5 0 0 0 2.5 2.5h13a2.5 2.5 0 0 0 2.5-2.5V13"/><path d="M15 24.5h16"/>' +
    '<path d="M15 29h16v8H15z" class="art-fill"/><path d="M32 17h3.2a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H32"/><path d="M11 43h24"/>',
  pourover: '<path d="M30.5 3.5c-1.6 2-3.6 4.6-4.6 8"/><path d="M9 12h30l-9.5 12.5h-11z"/><path d="M18.5 24.5v2.5h11v-2.5"/>' +
    '<path d="M24 29.5v2.6"/><path d="M14 33.5h20l-2.4 9h-15.2z"/><path d="M15.5 38h17l-.9 4.5H16.4z" class="art-fill"/>',
  moka: '<path d="M21 4.5h5"/><path d="M15 8h17l1.8 12.5H13.2z"/><path d="M15 8l-4.5-2.2"/><path d="M32 10.5h3.6l-2 10h-1.8"/>' +
    '<path d="M12.5 22.5h22"/><path d="M13 24.5h21l-3 14H16z"/><path d="M18 43.5c0-2 1.6-2.6 1.6-4.4 1.4 1.2 2.4 2.4 2.4 4.4"/>' +
    '<path d="M25 43.5c0-2 1.6-2.6 1.6-4.4 1.4 1.2 2.4 2.4 2.4 4.4"/>',
  coldbrew: '<path d="M29.5 4.5l-2.4 15"/><path d="M12 12h24l-3.2 29H15.2z"/>' +
    '<rect x="16.5" y="17.5" width="7.5" height="7.5" rx="1.6" transform="rotate(-12 20.25 21.25)"/>' +
    '<rect x="23.5" y="23" width="7.5" height="7.5" rx="1.6" transform="rotate(10 27.25 26.75)"/>' +
    '<path d="M14.2 31.5h19.6l-1 9.5H15.2z" class="art-fill"/><path d="M40 21v3M38.5 22.5h3"/>',
  aeropress: '<path d="M13 4.5h22"/><path d="M17 4.5v9h14v-9"/><path d="M15 13.5h18v17H15z"/><path d="M28.5 19h2.5M28.5 24h2.5"/>' +
    '<path d="M16 22h11v8.5H16z" class="art-fill"/><path d="M10.5 31h27"/><path d="M14 34h20v3.5a5 5 0 0 1-5 5H19a5 5 0 0 1-5-5z"/>' +
    '<path d="M34 35.5h1.8a2.6 2.6 0 0 1 0 5.2H33.4"/>',
  pro: '<circle cx="21" cy="25" r="13.5"/><circle cx="21" cy="25" r="9.5"/><path d="M34.5 21.5h2.8a3.5 3.5 0 0 1 0 7h-3.4"/>' +
    '<path d="M21 32.5c-4.4-3.2-6.4-5.7-6.4-8.3a3.2 3.2 0 0 1 6.4-1 3.2 3.2 0 0 1 6.4 1c0 2.6-2 5.1-6.4 8.3z" class="art-fill"/>' +
    '<path d="M21 17v15.5"/><path d="M39 4.5l1.3 3.2 3.2 1.3-3.2 1.3-1.3 3.2-1.3-3.2-3.2-1.3 3.2-1.3z"/>',
  explorer: '<circle cx="21" cy="27" r="14"/><ellipse cx="21" cy="27" rx="6" ry="14"/><path d="M7 27h28M9 20h24M9 34h24"/>' +
    '<path d="M36 3.5a6.5 6.5 0 0 1 6.5 6.5c0 4.8-6.5 11-6.5 11s-6.5-6.2-6.5-11A6.5 6.5 0 0 1 36 3.5z" class="art-pin"/>' +
    '<path d="M36 6.8c-1.8 1.8-1.8 4.6 0 6.4"/>'
};
var ICON_LOCK = '<svg viewBox="0 0 24 24" class="ico"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>';

var journey = { sel: '', seenTimer: 0, pop: '' };

function journeyHTML() {
  if (!state) return '';
  var s = journeyStats(state), got = state.badges || {};
  var n = BADGES.filter(function (b) { return got[b.id]; }).length, anyNew = false;
  // Each badge is a roaster's stamp in the accent ink: its name and motto
  // around the ring, the drawing inside, tilted as if pressed by hand.
  // Locked, only the dotted outline of where it will land.
  var TILT = [-7, 5, 4, -3, -9, 6, 8, -2, -5];
  var tiles = BADGES.map(function (b, i) {
    var on = !!got[b.id], isNew = on && !got[b.id].seen;
    if (isNew) anyNew = true;
    var art = '<svg viewBox="0 0 48 48" x="38" y="38" width="44" height="44" class="bdg-art">' + BADGE_ART[b.id] + '</svg>';
    var ring = [t(b.name), t(b.motto), 'Nº 0' + (i + 1), ''].join(' ★ ').trim().toUpperCase();
    var stamp = on
      ? '<svg viewBox="0 0 120 120" class="bdg-stamp" aria-hidden="true">' +
          '<defs><path id="bdg-ring-' + b.id + '" d="M60 60 m-44 0 a44 44 0 1 1 88 0 a44 44 0 1 1 -88 0"/></defs>' +
          '<circle cx="60" cy="60" r="57" class="st-ring"/>' + (b.id === 'pro' ? '<circle cx="60" cy="60" r="53" class="st-thin"/>' : '') +
          '<circle cx="60" cy="60" r="39" class="st-thin"/>' +
          '<text class="st-text"><textPath href="#bdg-ring-' + b.id + '" textLength="268" lengthAdjust="spacingAndGlyphs">' +
            esc(ring) + '</textPath></text>' + art + '</svg>'
      : '<svg viewBox="0 0 120 120" class="bdg-stamp" aria-hidden="true"><circle cx="60" cy="60" r="57" class="st-ghost"/>' + art + '</svg>';
    return '<button class="bdg' + (on ? ' on' : '') + (isNew ? ' is-new' : '') + '" data-action="badge-info" data-id="' + b.id + '" ' +
      'aria-haspopup="dialog" aria-expanded="' + (journey.pop === b.id ? 'true' : 'false') + '" ' +
      'style="--tilt:' + (on ? TILT[i] : 0) + 'deg" aria-label="' + esc(t(b.name) + ' — ' + (on ? t('Unlocked') : t('Locked'))) + '">' +
      stamp + '<span class="bdg-name">' + esc(t(b.name)) + '</span>' +
      (isNew ? '<em class="bdg-new">' + esc(t('New')) + '</em>' : '') + '</button>';
  }).join('');
  // The pop plays once: a moment after the page shows it, it's marked seen
  // (on every device), and the next repaint draws it settled.
  if (anyNew && !journey.seenTimer) {
    journey.seenTimer = setTimeout(function () {
      journey.seenTimer = 0;
      if (!state || !state.badges) return;
      var changed = false;
      Object.keys(state.badges).forEach(function (k) {
        if (state.badges[k] && !state.badges[k].seen) { state.badges[k].seen = true; changed = true; }
      });
      if (changed) save({ keepPristine: true });
    }, 2600);
  }
  return '<div class="acc-group journey">' +
      '<div class="jr-head"><span class="section-title">' + esc(t('Badges')) + '</span>' +
        '<span class="jr-count">' + esc(tf('{n} of {total} unlocked', { n: n, total: BADGES.length })) + '</span></div>' +
      '<div class="bdg-grid">' + tiles + '</div>' +
    '</div>';
  // The origins map (originsHTML) is off the page for now; its code and
  // world-map.js stay for when it comes back.
}

/* ---- the origins map ---- */
var worldLoad = null;
function loadWorld() {
  if (window.BREW_WORLD || worldLoad) return;
  worldLoad = new Promise(function (resolve, reject) {
    var own = document.querySelector('script[src*="app.js"]');
    var v = own && /[?&]v=([^&]+)/.exec(own.getAttribute('src'));
    var sc = document.createElement('script');
    sc.src = 'world-map.js' + (v ? '?v=' + v[1] : '');
    sc.onload = resolve;
    sc.onerror = function () { worldLoad = null; reject(); };
    document.head.appendChild(sc);
  });
  worldLoad.then(function () {
    var box = document.getElementById('originsMap');
    if (box && state) box.innerHTML = originsMapSVG(journeyStats(state));
  }, function () {
    var box = document.getElementById('originsMap');
    if (box) box.classList.add('is-failed');
  });
}

function recipesCount(n) { return n + ' ' + tPlural(n, 'recipe', 'recipes'); }

function originsMapSVG(s) {
  var W = window.BREW_WORLD;
  if (!W) { loadWorld(); return ''; }
  var max = 1;
  Object.keys(s.countries).forEach(function (k) { max = Math.max(max, s.countries[k]); });
  var off = '', on = '';
  Object.keys(W.c).forEach(function (id) {
    var n = s.countries[id];
    if (!n) { off += '<path d="' + W.c[id] + '"/>'; return; }
    on += '<path class="on' + (journey.sel === id ? ' sel' : '') + '" d="' + W.c[id] + '" data-iso="' + id + '" ' +
      'style="--k:' + (0.55 + 0.45 * n / max).toFixed(2) + '" tabindex="0" role="button" ' +
      'aria-label="' + esc(countryName(id) + ', ' + recipesCount(n)) + '"/>';
  });
  return '<svg viewBox="0 0 ' + W.w + ' ' + W.h + '" role="group" aria-label="' + esc(t('Coffee origins')) + '">' + off + on + '</svg>';
}

function originsInfo(s) {
  var ids = Object.keys(s.countries);
  if (journey.sel && s.countries[journey.sel]) {
    return '<b>' + esc(countryName(journey.sel)) + '</b> · ' + esc(recipesCount(s.countries[journey.sel]));
  }
  if (!ids.length) return esc(t('Set a country on your coffees to see where your beans come from.'));
  return '';
}

function originsHTML(s) {
  var ids = Object.keys(s.countries).sort(function (a, b) {
    return s.countries[b] - s.countries[a] || countryName(a).localeCompare(countryName(b));
  });
  if (journey.sel && !s.countries[journey.sel]) journey.sel = '';
  var chips = ids.map(function (id) {
    return '<button class="om-chip' + (journey.sel === id ? ' sel' : '') + '" data-iso="' + id + '">' +
      esc(countryName(id)) + ' <b>' + s.countries[id] + '</b></button>';
  }).join('');
  return '<div class="acc-group origins">' +
    '<div class="jr-head"><span class="section-title">' + esc(t('Coffee origins')) + '</span>' +
      '<span class="jr-count">' + esc(ids.length + ' ' + tPlural(ids.length, 'country', 'countries')) + '</span></div>' +
    '<div class="om-card">' +
      '<div class="om-map" id="originsMap">' + originsMapSVG(s) + '</div>' +
      '<p class="om-info" id="originsInfo" aria-live="polite">' + originsInfo(s) + '</p>' +
      (chips ? '<div class="om-chips">' + chips + '</div>' : '') +
    '</div>' +
  '</div>';
}

// Picking a country repaints only the map's own marks, not the page.
function originsPick(id) {
  if (!state) return;
  journey.sel = id || '';
  var s = journeyStats(state);
  [].forEach.call(document.querySelectorAll('.origins [data-iso]'), function (el) {
    el.classList.toggle('sel', el.getAttribute('data-iso') === journey.sel);
  });
  var info = document.getElementById('originsInfo');
  if (info) info.innerHTML = originsInfo(s);
}

document.addEventListener('click', function (ev) {
  var el = ev.target.closest && ev.target.closest('.origins [data-iso]');
  if (el) originsPick(el.getAttribute('data-iso') === journey.sel ? '' : el.getAttribute('data-iso'));
});
document.addEventListener('keydown', function (ev) {
  if (ev.key !== 'Enter' && ev.key !== ' ') return;
  var el = ev.target.closest && ev.target.closest('.om-map [data-iso]');
  if (el) { ev.preventDefault(); originsPick(el.getAttribute('data-iso')); }
});

// The coffee form's Country follows its Origin until it's picked by hand.
document.addEventListener('input', function (ev) {
  if (!ev.target || ev.target.id !== 'e-origin') return;
  var sel = document.getElementById('e-country');
  if (sel && sel.hasAttribute('data-auto')) sel.value = originCountry(ev.target.value) || 'none';
});
document.addEventListener('change', function (ev) {
  if (ev.target && ev.target.id === 'e-country') ev.target.removeAttribute('data-auto');
});

/* ---- a badge, up close ---- */
function badgeDetailBody(b) {
  var s = journeyStats(state), got = state.badges && state.badges[b.id];
  var parts = [];
  var about = {
    first: t('Unlocks with the first recipe you save — any coffee, any method.'),
    pro: t('Unlocks once you have a recipe on each of the six kinds of method the app knows.'),
    explorer: t('Unlocks once your recipes use beans from at least two countries. A coffee’s country is its Country field, or the country its origin names.')
  }[b.id] || tf('Unlocks with a recipe on a method whose type is {type}.', { type: t(b.type) });

  var status;
  if (got) status = '<span class="bdg-status on">' + esc(tf('Unlocked on {date}', { date: fmtDate(got.at) })) + '</span>';
  else status = '<span class="bdg-status">' + ICON_LOCK + esc(t('Locked')) + '</span>';

  var next = '';
  if (b.id === 'first' && !got) next = t('Add a recipe with the + button.');
  if (b.type) {
    var n = s.types[b.type] || 0;
    if (n) next = tf('{count} with this kind of method so far.', { count: recipesCount(n) });
    else if (s.haveType[b.type]) next = tf('Save a recipe with your {method} to unlock it.', { method: s.haveType[b.type] });
    else next = tf('None of your methods is a {type} yet. Add one under Library › Methods, then save a recipe with it.', { type: t(b.type) });
  }
  if (b.id === 'pro') {
    var done = METHOD_TYPES.filter(function (ty) { return s.types[ty]; }).length;
    next = tf('{n} of {total} kinds of method so far.', { n: done, total: METHOD_TYPES.length });
    parts.push('<ul class="bdg-checks">' + METHOD_TYPES.map(function (ty) {
      var c = s.types[ty] || 0;
      return '<li class="' + (c ? 'on' : '') + '"><span class="bdg-tick" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></span><span class="grow">' + esc(t(ty)) + '</span>' +
        '<span class="acc-meta">' + esc(c ? recipesCount(c) : t('Not yet')) + '</span></li>';
    }).join('') + '</ul>');
  }
  if (b.id === 'explorer') {
    var ids = Object.keys(s.countries);
    next = tf('{n} of 2 countries so far.', { n: Math.min(ids.length, 2) });
    if (ids.length) {
      parts.push('<ul class="bdg-checks">' + ids.map(function (id) {
        return '<li class="on"><span class="bdg-tick" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></span><span class="grow">' + esc(countryName(id)) + '</span>' +
          '<span class="acc-meta">' + esc(recipesCount(s.countries[id])) + '</span></li>';
      }).join('') + '</ul>');
    }
    if (s.noCountry) parts.push('<p class="bdg-hint">' + esc(tf('Recipes using a coffee with no country: {n}. Set the country on those coffees to count them.', { n: s.noCountry })) + '</p>');
  }
  return '<div class="bdg-detail' + (got ? ' on' : '') + '">' +
    '<div class="bdg-pop-head"><h3>' + esc(t(b.name)) + '</h3>' + status + '</div>' +
    '<p class="bdg-about">' + esc(about) + '</p>' +
    (next ? '<p class="bdg-next">' + esc(next) + '</p>' : '') +
    parts.join('') +
  '</div>';
}

/* A badge's help opens as a small card pointing at it, over the badges
   below, rather than a whole sheet. Tapping the badge again, anywhere
   outside, or Escape closes it. It is drawn into the page, so a repaint
   (a sync landing) draws it again where it was. */
function openBadge(id) {
  journey.pop = journey.pop === id ? '' : id;
  placeBadgePop(true);
}

function closeBadgePop() {
  if (!journey.pop) return;
  journey.pop = '';
  placeBadgePop();
}

function placeBadgePop(reveal) {
  var host = view.querySelector('.journey');
  if (!host) return;
  var old = host.querySelector('.bdg-pop');
  if (old) old.remove();
  [].forEach.call(host.querySelectorAll('.bdg'), function (el) {
    el.setAttribute('aria-expanded', el.getAttribute('data-id') === journey.pop ? 'true' : 'false');
  });
  var b = BADGES.filter(function (x) { return x.id === journey.pop; })[0];
  var tile = b && host.querySelector('.bdg[data-id="' + b.id + '"]');
  if (!tile) { journey.pop = ''; return; }
  var pop = document.createElement('div');
  pop.className = 'bdg-pop';
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', t(b.name));
  pop.style.setProperty('--b', 'var(--text-accent)');
  pop.innerHTML = badgeDetailBody(b);
  host.appendChild(pop);
  var hr = host.getBoundingClientRect(), tr = tile.getBoundingClientRect();
  pop.style.top = (tr.bottom - hr.top + 10) + 'px';
  pop.style.setProperty('--ax', Math.round(tr.left + tr.width / 2 - hr.left) + 'px');
  if (!reveal) return;
  // Keep the whole card clear of the floating nav.
  var nav = document.getElementById('appNav');
  var limit = nav && !nav.hidden && getComputedStyle(nav).position === 'fixed' && nav.getBoundingClientRect().top < window.innerHeight
    ? nav.getBoundingClientRect().top : window.innerHeight;
  var by = pop.getBoundingClientRect().bottom - (limit - 12);
  if (by > 0) window.scrollBy({ top: by, behavior: reduceMotion.matches ? 'auto' : 'smooth' });
}

document.addEventListener('click', function (ev) {
  if (!journey.pop || !ev.target.closest) return;
  if (ev.target.closest('.bdg-pop, .bdg')) return;
  closeBadgePop();
});
document.addEventListener('keydown', function (ev) {
  if (ev.key === 'Escape' && journey.pop && !stack.length) closeBadgePop();
});

/* ==========================================================
   Admin dashboard
   ----------------------------------------------------------
   Read-only, for accounts listed in admins/{uid} (added by hand in the
   Firebase console). The app only decides whether to show the way in;
   the data comes through Firestore, whose rules check the role again on
   every read, so the page opened by anyone else just gets
   permission-denied and says so.

   Everything here is counted from what the app actually stores:
   - accounts, joins and activity from profiles/{uid}, which the app
     writes once a day (so an account appears once it next opens the app);
   - recipes from each library, with their own creation dates;
   - coffees, roasters and equipment from each library. Only those added
     after this dashboard shipped carry a date, so their growth starts then.
   The built-in grinders, methods and styles every new library starts
   with are not counted as anything a user registered.
   ========================================================== */
var adminRole = null;
var admin = { data: null, error: '', unsub: null, logged: {} };
var adminView = { tab: 'overview', range: '30', q: '', sort: 'active', joined: 'all' };
var DAY_MS = 86400000;
var ADMIN_RANGES = [['7', 'Last 7 days'], ['30', 'Last 30 days'], ['90', 'Last 90 days'], ['365', 'Last 12 months'], ['all', 'All time']];

function onAdminPage() { return (location.hash || '').indexOf('#/admin') === 0; }

// After a refusal it waits for Try again rather than asking in a loop.
function adminWatch() {
  if (admin.unsub || admin.error || !window.Brew.watchAdminData) return;
  admin.unsub = window.Brew.watchAdminData(function (data) {
    admin.data = data;
    admin.error = '';
    if (onAdminPage()) render();
  }, function (err) {
    admin.error = err && err.code === 'permission-denied' ? 'denied' : 'failed';
    adminUnwatch();
    if (onAdminPage()) render();
  });
}
function adminUnwatch() {
  if (admin.unsub) { admin.unsub(); admin.unsub = null; }
}
// Once per session for each thing looked at, so the log reads as a
// record of visits rather than of repaints.
function adminLog(action, target) {
  var key = action + ':' + (target || '');
  if (admin.logged[key] || !currentUser || !window.Brew.logAdmin) return;
  admin.logged[key] = true;
  window.Brew.logAdmin(currentUser.uid, action, target);
}

var BUILTIN_IDS = null;
function builtinIds() {
  if (BUILTIN_IDS) return BUILTIN_IDS;
  var base = seed();
  BUILTIN_IDS = {};
  base.grinders.concat(base.methods, base.styles, builtinStyles())
    .forEach(function (e) { BUILTIN_IDS[e.id] = true; });
  return BUILTIN_IDS;
}

function adminUsers(data) {
  var ids = {}, b = builtinIds();
  Object.keys(data.libraries).forEach(function (k) { ids[k] = true; });
  Object.keys(data.profiles).forEach(function (k) { ids[k] = true; });
  return Object.keys(ids).map(function (uid) {
    var p = data.profiles[uid] || {}, L = data.libraries[uid] || {};
    function arr(k) { return Array.isArray(L[k]) ? L[k] : []; }
    function own(k) { return arr(k).filter(function (e) { return e && !b[e.id]; }); }
    return {
      uid: uid,
      name: typeof p.name === 'string' ? p.name : '',
      email: typeof p.email === 'string' ? p.email : '',
      createdAt: typeof p.createdAt === 'number' ? p.createdAt : null,
      lastActive: typeof p.lastActive === 'number' ? p.lastActive : null,
      days: Array.isArray(p.activeDays) ? p.activeDays : [],
      hasProfile: !!data.profiles[uid],
      recipes: arr('recipes'), coffees: arr('coffees'), roasters: arr('roasters'),
      grinders: own('grinders'), methods: own('methods'), styles: own('styles'),
      allGrinders: arr('grinders'), allMethods: arr('methods')
    };
  });
}
function adminName(u) {
  return u.name || u.email || t('Account') + ' ' + u.uid.slice(0, 6);
}
function adminItems(u) {
  return u.recipes.length + u.coffees.length + u.roasters.length + u.grinders.length + u.methods.length;
}

/* ---- time ---- */
function startOfDay(ms) { var d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); }
function rangeStart(range) {
  return range === 'all' ? -Infinity : startOfDay(Date.now()) - (Number(range) - 1) * DAY_MS;
}
function dayKeyOf(ms) {
  var d = new Date(ms);
  function two(n) { return (n < 10 ? '0' : '') + n; }
  return d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate());
}
function dayMs(key) {
  var p = String(key).split('-');
  return new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2])).getTime();
}
/* The periods a range is drawn in: days up to a month, weeks for 90 days,
   months beyond. "All time" starts at the earliest dated record. */
function adminBuckets(range, earliest) {
  var out = [], now = Date.now(), i, d;
  var fmtDay = { day: 'numeric', month: 'short' }, fmtMonth = { month: 'short', year: '2-digit' };
  if (range === '7' || range === '30') {
    var n = Number(range), s0 = startOfDay(now) - (n - 1) * DAY_MS;
    for (i = 0; i < n; i++) {
      d = new Date(s0 + i * DAY_MS);
      out.push({ start: d.getTime(), end: d.getTime() + DAY_MS, label: d.toLocaleDateString(locale(), fmtDay) });
    }
  } else if (range === '90') {
    var w0 = startOfDay(now) - 12 * 7 * DAY_MS - 6 * DAY_MS;
    for (i = 0; i < 13; i++) {
      d = new Date(w0 + i * 7 * DAY_MS);
      out.push({ start: d.getTime(), end: d.getTime() + 7 * DAY_MS,
        label: t('Week of') + ' ' + d.toLocaleDateString(locale(), fmtDay) });
    }
  } else {
    var nowD = new Date(now), months = 12;
    if (range === 'all' && earliest) {
      var e = new Date(earliest);
      months = Math.min(60, (nowD.getFullYear() - e.getFullYear()) * 12 + nowD.getMonth() - e.getMonth() + 1);
    }
    for (i = months - 1; i >= 0; i--) {
      var a = new Date(nowD.getFullYear(), nowD.getMonth() - i, 1);
      var b = new Date(nowD.getFullYear(), nowD.getMonth() - i + 1, 1);
      out.push({ start: a.getTime(), end: b.getTime(), label: a.toLocaleDateString(locale(), fmtMonth) });
    }
  }
  return out;
}
function countInto(buckets, times) {
  var counts = buckets.map(function () { return 0; });
  times.forEach(function (ms) {
    for (var i = 0; i < buckets.length; i++) {
      if (ms >= buckets[i].start && ms < buckets[i].end) { counts[i]++; return; }
    }
  });
  return counts;
}

/* ---- tallies ---- */
function looseKey(s) { return String(s || '').trim().toLowerCase().replace(/\s+/g, ' '); }
// Counts by a loosely matched name, shown as it was first written.
function tally(values) {
  var map = {};
  values.forEach(function (v) {
    var k = looseKey(v);
    if (!k) return;
    if (!map[k]) map[k] = { label: String(v).trim(), value: 0 };
    map[k].value++;
  });
  return Object.keys(map).map(function (k) { return map[k]; })
    .sort(function (a, b) { return b.value - a.value || a.label.localeCompare(b.label); });
}
function byId(list) {
  var m = {};
  list.forEach(function (e) { if (e && e.id) m[e.id] = e; });
  return m;
}
// Every recipe across accounts, with the names its ids point to in its
// own library.
function adminRecipes(users) {
  var out = [];
  users.forEach(function (u) {
    var me = byId(u.allMethods), gr = byId(u.allGrinders), co = byId(u.coffees);
    u.recipes.forEach(function (r) {
      out.push({
        user: u, at: typeof r.createdAt === 'number' ? r.createdAt : null,
        method: me[r.methodId] ? me[r.methodId].name : '',
        grinder: gr[r.grinderId] ? gr[r.grinderId].name : '',
        coffee: co[r.coffeeId] ? co[r.coffeeId].name : ''
      });
    });
  });
  return out;
}
function datesOf(list) {
  return list.map(function (e) { return e.createdAt; }).filter(function (v) { return typeof v === 'number'; });
}
function avg(total, n) { return n ? (Math.round(total / n * 10) / 10).toLocaleString(locale()) : '0'; }
function fmtInt(n) { return Number(n).toLocaleString(locale()); }
function fmtDate(ms) { return ms ? new Date(ms).toLocaleDateString(locale(), { day: 'numeric', month: 'short', year: 'numeric' }) : '—'; }

/* ---- pieces ---- */
// text: a date or a phrase rather than a number, set smaller so it fits.
function statCard(label, value, sub, text) {
  return '<div class="adm-stat"><span class="k">' + esc(label) + '</span>' +
    '<span class="v' + (text ? ' is-text' : '') + '">' + esc(value) + '</span>' +
    (sub ? '<span class="s">' + esc(sub) + '</span>' : '') + '</div>';
}
/* One measure per period as columns. Hover or focus a column for its
   value; the same numbers sit in a table for screen readers. */
function columnChart(title, buckets, counts, opts) {
  opts = opts || {};
  var max = Math.max.apply(null, counts.concat([0]));
  var total = counts.reduce(function (a, b) { return a + b; }, 0);
  var head = '<div class="adm-chart-head"><h3>' + esc(title) + '</h3>' +
    '<span class="adm-chart-total">' + esc(opts.total != null ? opts.total : fmtInt(total)) + '</span></div>';
  if (!total) {
    return '<section class="adm-chart">' + head + '<p class="adm-empty">' + esc(t('None in this period.')) + '</p>' +
      (opts.note ? '<p class="adm-note">' + esc(opts.note) + '</p>' : '') + '</section>';
  }
  var cols = buckets.map(function (b, i) {
    var h = max ? Math.max(counts[i] ? 3 : 0, Math.round(counts[i] / max * 100)) : 0;
    var tip = b.label + ' · ' + fmtInt(counts[i]) + (opts.unit ? ' ' + opts.unit : '') +
      (opts.cumulative ? ' · ' + t('total') + ' ' + fmtInt(opts.cumulative[i]) : '');
    return '<span class="adm-col" tabindex="0" data-tip="' + esc(tip) + '" aria-label="' + esc(tip) + '">' +
      '<i style="height:' + h + '%"></i></span>';
  }).join('');
  var mid = Math.floor((buckets.length - 1) / 2);
  return '<section class="adm-chart">' + head +
    '<div class="adm-plot"><span class="adm-max">' + fmtInt(max) + '</span>' +
      '<div class="adm-cols" style="--n:' + buckets.length + '">' + cols + '</div></div>' +
    '<div class="adm-axis"><span>' + esc(buckets[0].label) + '</span>' +
      (buckets.length > 2 ? '<span>' + esc(buckets[mid].label) + '</span>' : '') +
      '<span>' + esc(buckets[buckets.length - 1].label) + '</span></div>' +
    '<table class="sr-only"><caption>' + esc(title) + '</caption>' +
      buckets.map(function (b, i) { return '<tr><th>' + esc(b.label) + '</th><td>' + counts[i] + '</td></tr>'; }).join('') +
    '</table>' +
    (opts.note ? '<p class="adm-note">' + esc(opts.note) + '</p>' : '') +
  '</section>';
}
// Ranked rows: name, a bar to scale, the number written out.
function barList(title, rows, opts) {
  opts = opts || {};
  var shown = rows.slice(0, opts.limit || 8);
  var max = shown.length ? shown[0].value : 0;
  var body = shown.length ? '<ol class="adm-bars">' + shown.map(function (r) {
    var inner = '<span class="adm-bar-l">' + esc(r.label) + (r.sub ? '<small>' + esc(r.sub) + '</small>' : '') + '</span>' +
      '<span class="adm-bar-t"><i style="width:' + (max ? Math.max(2, r.value / max * 100) : 0) + '%"></i></span>' +
      '<span class="adm-bar-v">' + fmtInt(r.value) + '</span>';
    return '<li>' + (r.href ? '<a href="' + esc(r.href) + '">' + inner + '</a>' : inner) + '</li>';
  }).join('') + '</ol>'
    : '<p class="adm-empty">' + esc(opts.empty || t('Nothing recorded yet.')) + '</p>';
  return '<section class="adm-chart">' +
    '<div class="adm-chart-head"><h3>' + esc(title) + '</h3>' +
      (opts.unit ? '<span class="adm-chart-total">' + esc(opts.unit) + '</span>' : '') + '</div>' +
    body + '</section>';
}
function rangeSegs(current, action) {
  return '<div class="segs adm-range" role="group" aria-label="' + esc(t('Date range')) + '">' +
    ADMIN_RANGES.map(function (r) {
      return '<button type="button" class="seg' + (current === r[0] ? ' on' : '') + '" data-adm="' + action +
        '" data-v="' + r[0] + '" aria-pressed="' + (current === r[0]) + '">' +
        '<span class="adm-long">' + esc(t(r[1])) + '</span><span class="adm-short">' + esc(r[0] === 'all' ? t('All') : r[0] === '365' ? '12m' : r[0] + 'd') + '</span></button>';
    }).join('') + '</div>';
}

/* ---- page ---- */
function renderAdmin(hash) {
  view.classList.remove('view-enter');
  var detail = hash.match(/^#\/admin\/u\/(.+)$/);
  var shell = function (inner) {
    view.innerHTML = '<div class="adm">' + inner + '</div>';
    Array.prototype.forEach.call(view.querySelectorAll('.segs'), function (box) { tabsLens(box); });
  };
  if (adminRole !== 'admin') {
    shell(emptyState({ art: ES_ART.search(), title: t('Not available'),
      copy: t('This area is only for the app’s administrators.'),
      actions: '<a class="btn btn-primary es-btn" href="#/">' + esc(t('Back to the app')) + '</a>' }));
    return;
  }
  adminWatch();
  if (admin.error) {
    shell(emptyState({ art: ES_ART.search(), title: t(admin.error === 'denied' ? 'No access' : 'Couldn’t load the data'),
      copy: t(admin.error === 'denied'
        ? 'The server didn’t confirm this account as an administrator.'
        : 'Check the connection and try again.'),
      actions: '<button class="btn btn-primary es-btn" data-adm="retry">' + esc(t('Try again')) + '</button>' }));
    return;
  }
  if (!admin.data) {
    shell('<div class="adm-head"><h1>' + esc(t('Dashboard')) + '</h1></div>' +
      '<div class="adm-loading" role="status">' + esc(t('Loading data…')) + '</div>');
    return;
  }
  var users = adminUsers(admin.data);
  if (detail) {
    var u = users.filter(function (x) { return x.uid === decodeURIComponent(detail[1]); })[0];
    adminLog('view-user', u ? u.uid : '');
    shell(adminUserHTML(u));
    return;
  }
  adminLog('open-dashboard', '');
  var tabs = [['overview', 'Overview'], ['users', 'Users'], ['content', 'Content']];
  shell(
    '<div class="adm-head"><h1>' + esc(t('Dashboard')) + '</h1>' +
      '<p>' + esc(t('Live, read-only. Built-in equipment every library starts with is left out of the counts.')) + '</p></div>' +
    '<div class="segs adm-tabs" role="tablist">' + tabs.map(function (x) {
      var on = adminView.tab === x[0];
      return '<button type="button" role="tab" aria-selected="' + on + '" class="seg' + (on ? ' on' : '') +
        '" data-adm="tab" data-v="' + x[0] + '">' + esc(t(x[1])) + '</button>';
    }).join('') + '</div>' +
    (adminView.tab === 'users' ? adminUsersHTML(users)
      : adminView.tab === 'content' ? adminContentHTML(users)
      : adminOverviewHTML(users)));
}

function adminOverviewHTML(users) {
  var now = Date.now(), today = startOfDay(now);
  var wd = (new Date(today).getDay() + 6) % 7;            // Monday starts the week
  var weekStart = today - wd * DAY_MS;
  var monthStart = new Date(new Date(now).getFullYear(), new Date(now).getMonth(), 1).getTime();
  var since = rangeStart(adminView.range);
  var joined = users.map(function (u) { return u.createdAt; }).filter(function (v) { return v != null; });
  var activeIn = users.filter(function (u) {
    return u.days.some(function (k) { return dayMs(k) >= since; }) || (u.lastActive != null && u.lastActive >= since);
  }).length;
  var noProfile = users.filter(function (u) { return !u.hasProfile; }).length;

  var recipes = adminRecipes(users);
  var recipeTimes = recipes.map(function (r) { return r.at; }).filter(function (v) { return v != null; });
  var coffeeTimes = [], roasterTimes = [];
  users.forEach(function (u) { coffeeTimes = coffeeTimes.concat(datesOf(u.coffees)); roasterTimes = roasterTimes.concat(datesOf(u.roasters)); });
  var earliest = Math.min.apply(null, joined.concat(recipeTimes, [now]));
  var buckets = adminBuckets(adminView.range, earliest);

  // Accounts that joined in each period, and how many there were by its end.
  var joins = countInto(buckets, joined);
  var before = joined.filter(function (v) { return v < buckets[0].start; }).length, run = before;
  var cumulative = joins.map(function (n) { run += n; return run; });

  // Distinct accounts active in each period, from the days each one used the app.
  var active = buckets.map(function (b) {
    return users.filter(function (u) {
      return u.days.some(function (k) { var ms = dayMs(k); return ms >= b.start && ms < b.end; });
    }).length;
  });

  var withLib = users.filter(function (u) { return u.recipes.length || u.coffees.length || u.roasters.length; }).length || users.length;
  var sum = function (k) { return users.reduce(function (a, u) { return a + u[k].length; }, 0); };
  var inRange = recipes.filter(function (r) { return r.at != null && r.at >= since; });
  var methodsUsed = tally(recipes.map(function (r) { return r.method; })).length;

  var topUsers = users.map(function (u) {
    var n = u.recipes.filter(function (r) { return typeof r.createdAt === 'number' && r.createdAt >= since; }).length;
    return { label: adminName(u), value: n, href: '#/admin/u/' + encodeURIComponent(u.uid), sub: u.email && u.name ? u.email : '' };
  }).filter(function (r) { return r.value; }).sort(function (a, b) { return b.value - a.value; });

  return rangeSegs(adminView.range, 'range') +
    '<h2 class="adm-sec">' + esc(t('Accounts')) + '</h2>' +
    '<div class="adm-stats">' +
      statCard(t('Total accounts'), fmtInt(users.length), noProfile ? tf('{n} not seen since the dashboard shipped', { n: noProfile }) : '') +
      statCard(t('New today'), fmtInt(joined.filter(function (v) { return v >= today; }).length)) +
      statCard(t('New this week'), fmtInt(joined.filter(function (v) { return v >= weekStart; }).length), t('Since Monday')) +
      statCard(t('New this month'), fmtInt(joined.filter(function (v) { return v >= monthStart; }).length), t('Since the 1st')) +
      statCard(t('Active users'), fmtInt(activeIn), t(rangeLabel(adminView.range))) +
    '</div>' +
    '<div class="adm-grid">' +
      columnChart(t('New accounts'), buckets, joins, { cumulative: cumulative, total: tf('{n} with a join date', { n: fmtInt(cumulative[cumulative.length - 1] || 0) }) }) +
      columnChart(t('Active users'), buckets, active, { unit: t('active'), total: '',
        note: t('Counted from the days each account opened the app — kept for 120 days, recorded from the dashboard’s launch on.') }) +
    '</div>' +

    '<h2 class="adm-sec">' + esc(t('Coffee and brewing')) + '</h2>' +
    '<div class="adm-stats">' +
      statCard(t('Recipes'), fmtInt(recipes.length), tf('{n} in this period', { n: fmtInt(inRange.length) })) +
      statCard(t('Coffees'), fmtInt(sum('coffees'))) +
      statCard(t('Roasters'), fmtInt(sum('roasters'))) +
      statCard(t('Grinders'), fmtInt(sum('grinders')), t('Added by users')) +
      statCard(t('Brewing equipment'), fmtInt(sum('methods')), t('Added by users')) +
      statCard(t('Brewing methods in use'), fmtInt(methodsUsed)) +
    '</div>' +
    '<div class="adm-grid">' +
      columnChart(t('Recipes created'), buckets, countInto(buckets, recipeTimes)) +
      columnChart(t('Coffees and roasters added'), buckets, countInto(buckets, coffeeTimes.concat(roasterTimes)),
        { note: t('Coffees and roasters carry a date from the dashboard’s launch on — earlier ones aren’t counted here.') }) +
    '</div>' +

    '<h2 class="adm-sec">' + esc(t('Engagement')) + '</h2>' +
    '<div class="adm-stats">' +
      statCard(t('Recipes per user'), avg(sum('recipes'), withLib)) +
      statCard(t('Coffees per user'), avg(sum('coffees'), withLib)) +
      statCard(t('Roasters per user'), avg(sum('roasters'), withLib)) +
      statCard(t('Grinders per user'), avg(sum('grinders'), withLib), t('Added by users')) +
    '</div>' +
    '<p class="adm-note">' + esc(tf('Averages are over the {n} accounts with anything in their library.', { n: withLib })) + '</p>' +
    '<div class="adm-grid">' +
      barList(t('Most popular brewing methods'), tally(inRange.map(function (r) { return r.method; })),
        { unit: t('recipes'), empty: t('No recipes in this period.') }) +
      barList(t('Most active users'), topUsers, { unit: t('recipes'), limit: 6, empty: t('No recipes in this period.') }) +
    '</div>';
}
function rangeLabel(range) {
  return ADMIN_RANGES.filter(function (r) { return r[0] === range; })[0][1];
}

function adminUsersHTML(users) {
  return '<div class="adm-filters">' +
      '<label class="search-pill adm-search">' + ICON.search +
        '<input id="admQ" type="search" placeholder="' + esc(t('Search name or email')) + '" value="' + esc(adminView.q) + '" autocomplete="off" /></label>' +
      '<label class="adm-sort"><span>' + esc(t('Sort')) + '</span>' +
        '<select class="inp" id="admSort">' +
          [['active', 'Last active'], ['new', 'Newest'], ['recipes', 'Most recipes'], ['coffees', 'Most coffees'], ['items', 'Most items']]
            .map(function (o) { return '<option value="' + o[0] + '"' + (adminView.sort === o[0] ? ' selected' : '') + '>' + esc(t(o[1])) + '</option>'; }).join('') +
        '</select></label>' +
    '</div>' +
    '<div class="adm-joined"><span>' + esc(t('Joined')) + '</span>' + rangeSegs(adminView.joined, 'joined') + '</div>' +
    '<div id="admList">' + adminUserListHTML(users) + '</div>';
}
function adminUserListHTML(users) {
  var q = adminView.q.trim().toLowerCase(), since = rangeStart(adminView.joined);
  var list = users.filter(function (u) {
    if (adminView.joined !== 'all' && !(u.createdAt != null && u.createdAt >= since)) return false;
    return !q || (u.name + ' ' + u.email).toLowerCase().indexOf(q) !== -1;
  });
  var key = {
    active: function (u) { return u.lastActive || 0; },
    'new': function (u) { return u.createdAt || 0; },
    recipes: function (u) { return u.recipes.length; },
    coffees: function (u) { return u.coffees.length; },
    items: adminItems
  }[adminView.sort] || function () { return 0; };
  list.sort(function (a, b) { return key(b) - key(a) || adminName(a).localeCompare(adminName(b)); });
  if (!list.length) return '<p class="adm-empty">' + esc(t('No accounts match.')) + '</p>';
  var shown = list.slice(0, 200);
  return '<p class="adm-count">' + esc(list.length === 1 ? t('1 account') : tf('{n} accounts', { n: fmtInt(list.length) })) + '</p>' +
    '<ul class="adm-users">' + shown.map(function (u) {
      return '<li><a class="adm-user" href="#/admin/u/' + encodeURIComponent(u.uid) + '">' +
        '<span class="adm-user-id"><b>' + esc(adminName(u)) + '</b>' +
          (u.email && u.name ? '<small>' + esc(u.email) + '</small>' : '') + '</span>' +
        '<span class="adm-user-dates"><small>' + esc(t('Joined')) + ' ' + esc(fmtDate(u.createdAt)) + '</small>' +
          '<small>' + esc(t('Active')) + ' ' + esc(u.lastActive ? agoLabel(u.lastActive) : '—') + '</small></span>' +
        '<span class="adm-user-n">' +
          [[u.recipes.length, 'recipes'], [u.coffees.length, 'coffees'], [u.roasters.length, 'roasters'], [u.grinders.length, 'grinders']]
            .map(function (x) { return '<span><b>' + x[0] + '</b>' + esc(t(x[1])) + '</span>'; }).join('') +
        '</span>' + ICON.chevRight + '</a></li>';
    }).join('') + '</ul>' +
    (list.length > shown.length ? '<p class="adm-note">' + esc(tf('Showing the first {n} — search to narrow it down.', { n: shown.length })) + '</p>' : '');
}

function adminUserHTML(u) {
  var back = '<a class="adm-back" href="#/admin">' + ICON.back + esc(t('All accounts')) + '</a>';
  if (!u) {
    return back + emptyState({ art: ES_ART.search(), title: t('Account not found'), copy: t('It may have been removed.') });
  }
  var recipes = adminRecipes([u]);
  var buckets = adminBuckets('365');
  var recent = recipes.filter(function (r) { return r.at != null; }).sort(function (a, b) { return b.at - a.at; }).slice(0, 6);
  return back +
    '<div class="adm-head"><h1>' + esc(adminName(u)) + '</h1>' +
      (u.email && u.name ? '<p>' + esc(u.email) + '</p>' : '') + '</div>' +
    '<div class="adm-stats">' +
      statCard(t('Joined'), fmtDate(u.createdAt), '', true) +
      statCard(t('Last active'), u.lastActive ? agoLabel(u.lastActive) : '—', '', true) +
      statCard(t('Active days'), fmtInt(u.days.length), t('Last 120 days')) +
    '</div>' +
    '<div class="adm-stats">' +
      statCard(t('Recipes'), fmtInt(u.recipes.length)) +
      statCard(t('Coffees'), fmtInt(u.coffees.length)) +
      statCard(t('Roasters'), fmtInt(u.roasters.length)) +
      statCard(t('Grinders'), fmtInt(u.grinders.length), t('Added by them')) +
      statCard(t('Brewing equipment'), fmtInt(u.methods.length), t('Added by them')) +
      statCard(t('Recipe styles'), fmtInt(u.styles.length), t('Added by them')) +
    '</div>' +
    '<div class="adm-grid">' +
      columnChart(t('Recipes created'), buckets, countInto(buckets, recipes.map(function (r) { return r.at; }).filter(function (v) { return v != null; }))) +
      barList(t('Brewing methods'), tally(recipes.map(function (r) { return r.method; })), { unit: t('recipes') }) +
    '</div>' +
    '<section class="adm-chart"><div class="adm-chart-head"><h3>' + esc(t('Latest recipes')) + '</h3></div>' +
      (recent.length ? '<ul class="adm-recent">' + recent.map(function (r) {
        return '<li><span>' + esc(r.coffee || '—') + '<small>' + esc(r.method || '—') + '</small></span><time>' + esc(fmtDate(r.at)) + '</time></li>';
      }).join('') + '</ul>' : '<p class="adm-empty">' + esc(t('No recipes yet.')) + '</p>') +
    '</section>';
}

function adminContentHTML(users) {
  var since = rangeStart(adminView.range);
  var recipes = adminRecipes(users);
  var inRange = recipes.filter(function (r) { return r.at != null && r.at >= since; });
  var withLib = users.filter(function (u) { return u.recipes.length || u.coffees.length; }).length || users.length;
  var all = function (k) { return users.reduce(function (a, u) { return a.concat(u[k]); }, []); };
  var coffees = all('coffees'), roasters = all('roasters');
  var field = function (k) { return coffees.map(function (c) { return c[k]; }); };
  var filled = function (k) { return coffees.filter(function (c) { return looseKey(c[k]); }).length; };

  // Roasters by how many accounts have them, then by how many entries.
  var roasterUsers = {};
  users.forEach(function (u) {
    var seen = {};
    u.roasters.forEach(function (r) {
      var k = looseKey(r.name);
      if (!k || seen[k]) return;
      seen[k] = true;
      if (!roasterUsers[k]) roasterUsers[k] = { label: String(r.name).trim(), value: 0 };
      roasterUsers[k].value++;
    });
  });
  var roasterRows = Object.keys(roasterUsers).map(function (k) { return roasterUsers[k]; })
    .sort(function (a, b) { return b.value - a.value || a.label.localeCompare(b.label); });

  var recent = recipes.filter(function (r) { return r.at != null; }).sort(function (a, b) { return b.at - a.at; }).slice(0, 8);

  return rangeSegs(adminView.range, 'range') +
    '<h2 class="adm-sec">' + esc(t('Recipes')) + '</h2>' +
    '<div class="adm-stats">' +
      statCard(t('Total recipes'), fmtInt(recipes.length)) +
      statCard(t('In this period'), fmtInt(inRange.length), t(rangeLabel(adminView.range))) +
      statCard(t('Recipes per user'), avg(recipes.length, withLib)) +
    '</div>' +
    '<div class="adm-grid">' +
      barList(t('Most popular brewing methods'), tally(inRange.map(function (r) { return r.method; })), { unit: t('recipes'), empty: t('No recipes in this period.') }) +
      '<section class="adm-chart"><div class="adm-chart-head"><h3>' + esc(t('Recently created')) + '</h3></div>' +
        (recent.length ? '<ul class="adm-recent">' + recent.map(function (r) {
          return '<li><span>' + esc(r.coffee || '—') + '<small>' + esc((r.method || '—') + ' · ' + adminName(r.user)) + '</small></span>' +
            '<time>' + esc(fmtDate(r.at)) + '</time></li>';
        }).join('') + '</ul>' : '<p class="adm-empty">' + esc(t('No recipes yet.')) + '</p>') +
      '</section>' +
    '</div>' +

    '<h2 class="adm-sec">' + esc(t('Coffees')) + '</h2>' +
    '<div class="adm-stats">' +
      statCard(t('Registered coffees'), fmtInt(coffees.length)) +
      statCard(t('With an origin'), fmtInt(filled('origin'))) +
      statCard(t('With a process'), fmtInt(filled('process'))) +
      statCard(t('With a variety'), fmtInt(filled('varietal'))) +
    '</div>' +
    '<div class="adm-grid adm-grid-3">' +
      barList(t('Origins'), tally(field('origin')), { unit: t('coffees') }) +
      barList(t('Processes'), tally(field('process')), { unit: t('coffees') }) +
      barList(t('Varieties'), tally(field('varietal')), { unit: t('coffees') }) +
    '</div>' +

    '<h2 class="adm-sec">' + esc(t('Roasters')) + '</h2>' +
    '<div class="adm-stats">' +
      statCard(t('Registered roasters'), fmtInt(roasters.length)) +
      statCard(t('Different roasters'), fmtInt(roasterRows.length), t('Same name counted once')) +
    '</div>' +
    '<div class="adm-grid">' +
      barList(t('Most registered roasters'), roasterRows, { unit: t('accounts') }) +
      barList(t('Coffees per roaster'), tally(coffees.map(function (c) { return c.roaster; })), { unit: t('coffees') }) +
    '</div>' +

    '<h2 class="adm-sec">' + esc(t('Grinders and equipment')) + '</h2>' +
    '<div class="adm-stats">' +
      statCard(t('Grinders added by users'), fmtInt(all('grinders').length)) +
      statCard(t('Equipment added by users'), fmtInt(all('methods').length)) +
    '</div>' +
    '<div class="adm-grid">' +
      barList(t('Most used grinders'), tally(recipes.map(function (r) { return r.grinder; })), { unit: t('recipes') }) +
      barList(t('Most used brewing equipment'), tally(recipes.map(function (r) { return r.method; })), { unit: t('recipes') }) +
    '</div>' +
    '<p class="adm-note">' + esc(t('“Most used” counts every recipe that names the grinder or equipment, built-in ones included.')) + '</p>';
}

/* ---- controls ---- */
document.addEventListener('click', function (ev) {
  var b = ev.target.closest('[data-adm]');
  if (!b) return;
  var what = b.getAttribute('data-adm'), v = b.getAttribute('data-v');
  if (what === 'tab') adminView.tab = v;
  else if (what === 'range') adminView.range = v;
  else if (what === 'joined') adminView.joined = v;
  else if (what === 'retry') { admin.error = ''; adminWatch(); }
  else return;
  ev.preventDefault();
  render();
});
document.addEventListener('input', function (ev) {
  if (ev.target.id !== 'admQ') return;
  adminView.q = ev.target.value.slice(0, 120);
  var box = document.getElementById('admList');
  if (box && admin.data) box.innerHTML = adminUserListHTML(adminUsers(admin.data));
});
document.addEventListener('change', function (ev) {
  if (ev.target.id !== 'admSort') return;
  adminView.sort = ev.target.value;
  var box = document.getElementById('admList');
  if (box && admin.data) box.innerHTML = adminUserListHTML(adminUsers(admin.data));
});

// One tooltip for every column: on hover, and on keyboard focus.
(function () {
  var tip = null;
  function show(el) {
    if (!tip) { tip = document.createElement('div'); tip.className = 'adm-tip'; tip.setAttribute('aria-hidden', 'true'); document.body.appendChild(tip); }
    tip.textContent = el.getAttribute('data-tip');
    var r = el.getBoundingClientRect();
    tip.style.left = Math.round(r.left + r.width / 2) + 'px';
    tip.style.top = Math.round(r.top) + 'px';
    tip.classList.add('on');
  }
  function hide() { if (tip) tip.classList.remove('on'); }
  ['pointerover', 'focusin'].forEach(function (e) {
    document.addEventListener(e, function (ev) {
      var el = ev.target.closest && ev.target.closest('.adm [data-tip]');
      if (el) show(el); else hide();
    });
  });
  document.addEventListener('scroll', hide, true);
})();

/* ---- recipe (F4) ----
   Dose stepper. Scales this brew without touching the saved recipe: the
   ratio stays locked, water follows the dose, and the pours rescale —
   formula styles recompute from the new numbers, hand-written steps have
   their grams scaled by the same factor. The timer reads the same scaled
   copy, so what you set here is what you brew. Forgotten as soon as you
   leave the recipe. */
var doseView = { id: null, dose: null };

function scalable(r) {
  var d = Number(r.dose), w = Number(r.water);
  return d > 0 && w > 0;
}

// The dose card's big numbers step down a size as they get longer, so a
// litre of water ("60 g → 1000 g") still fits between the − and + buttons.
function doseNumsSize(r) {
  var len = num(r.dose).length + num(r.water).length;
  return len >= 8 ? ' is-xxlong' : len >= 7 ? ' is-xlong' : len >= 6 ? ' is-long' : '';
}

function viewRecipe(r) {
  if (!r || doseView.id !== r.id || doseView.dose == null || !scalable(r)) return r;
  var k = doseView.dose / Number(r.dose);
  var out = Object.assign({}, r);
  out.dose = doseView.dose;
  out.water = Math.round(Number(r.water) * k);
  if (r.steps && r.steps.length) {
    out.steps = r.steps.map(function (st) {
      var w = Number(st.water);
      return Object.assign({}, st, w ? { water: Math.round(w * k) } : {});
    });
  }
  return out;
}

function stepsF4HTML(steps) {
  var run = 0;
  return steps.map(function (st, i) {
    var w = Number(st.water) || 0;
    run += w;
    return '<li class="rd-step">' +
      '<span class="rd-dot' + (i === 0 ? ' is-first' : '') + '" aria-hidden="true"></span>' +
      '<span class="rd-t">' + esc(st.t || '') + '</span>' +
      '<span class="rd-l">' + esc(t(st.label || '')) + '</span>' +
      (w ? '<span class="rd-w">+' + w + ' · ' + run + ' g</span>' : '<span class="rd-w"></span>') +
    '</li>';
  }).join('');
}

/* The top of a recipe reads like the label on its bag: the roaster across
   the top, the coffee's name, then the facts the coffee has on record —
   origin, process, altitude, varietal — and its tasting notes.
   Facts that are not on record are left out, not shown empty. */
var BEAN_MARK = '<svg viewBox="0 0 24 24" class="ico bean-mark" aria-hidden="true">' + BREWER_SVG.bean + '</svg>';

function bagLabelHTML(r, c, roaster) {
  var facts = '';
  function fact(k, v) {
    if (v) facts += '<div class="bl-fact"><dt>' + esc(k) + '</dt><dd>' + v + '</dd></div>';
  }
  if (c) {
    fact(t('Origin'), esc(c.origin));
    fact(t('Process'), esc(c.process));
    fact(t('Altitude'), c.altitude ? esc(String(c.altitude)) : '');
    fact(t('Varietal'), esc(c.varietal));
  }
  var notes = c && c.notes ? String(c.notes).split(/\s*[,;\n·]\s*/).filter(Boolean) : [];
  // Short comma lists read as chips; anything longer stays a sentence.
  var asChips = notes.length > 1 && notes.length <= 8 && notes.every(function (n) { return n.length <= 24; });
  return '<section class="bag-label">' +
    '<span class="bl-valve" aria-hidden="true"><i></i></span>' +
    (roaster ? '<span class="bl-roaster">' + esc(roaster) + '</span>' : '') +
    '<h1 class="rd-name">' + esc(titleOf(r)) + '</h1>' +
    (r.rating ? '<span class="rd-score">' + stars(r.rating) + '</span>' : '') +
    (facts ? '<dl class="bl-facts">' + facts + '</dl>' : '') +
    (notes.length
      ? (asChips
        ? '<div class="bl-notes" aria-label="' + esc(t('Tasting notes')) + '">' +
            notes.map(function (n) { return '<span>' + esc(n) + '</span>'; }).join('') + '</div>'
        : '<p class="bl-notes-text">' + esc(c.notes) + '</p>')
      : '') +
  '</section>';
}

function renderDetail(id, keepScroll) {
  view.classList.remove('view-enter');
  var saved = recipeById(id);
  if (!saved) {
    view.innerHTML = '<div class="detail rd"><div class="rd-top"><a class="rd-btn glass" data-glass="4" href="#/" aria-label="' + esc(t('Back')) + '">' + ICON.back + '</a></div>' +
      emptyState({ art: ES_ART.ring(), title: t('This recipe isn’t here'),
        copy: t('Only the ring is left. It may have been deleted, or the link came from another library.'),
        actions: '<a class="btn btn-primary es-btn" href="#/">' + ICON.back + esc(t('Back to recipes')) + '</a>' }) + '</div>';
    return;
  }
  if (doseView.id !== id) doseView = { id: id, dose: null };
  var r = viewRecipe(saved);
  var scaledNow = doseView.dose != null && doseView.dose !== Number(saved.dose);

  var c = findIn('coffee', r.coffeeId);
  var st = findIn('style', r.styleId);
  var gr = findIn('grinder', r.grinderId);
  var me = findIn('method', r.methodId);
  var styleDriven = hasFormula(r.styleId);
  var steps = effectiveSteps(r);
  var roaster = roasterOf(r);

  var specs = '';
  function spec(k, v) { if (v) specs += '<div class="rd-spec"><dt>' + esc(k) + '</dt><dd>' + esc(v) + '</dd></div>'; }
  if (c) {
    var ro = c.roasterId ? findIn('roaster', c.roasterId) : null;
    if (ro && ro.location) spec(t('Roastery'), ro.location);
  }
  if (st && st.author) spec(t('Devised by'), st.author);

  // The dose card: a stepper when the recipe has both weights to scale,
  // otherwise just the numbers it does have.
  var doseCard;
  if (scalable(saved)) {
    doseCard = '<section class="rd-dose">' +
      '<div class="rd-dose-top"><span>' + esc(t('Brewing for')) + '</span>' +
        '<span class="rd-lock">' + esc(t('Ratio locked')) + ' · ' + ratio(r.dose, r.water) + '</span></div>' +
      '<div class="rd-dose-row">' +
        '<button type="button" class="rd-step-btn" data-action="dose-step" data-d="-1" aria-label="' + esc(t('Less coffee')) + '"' +
          (Number(r.dose) <= 1 ? ' disabled' : '') + '>' + ICON.minus + '</button>' +
        '<div class="rd-dose-nums' + doseNumsSize(r) + '">' +
          '<span><b>' + num(r.dose) + '<small>g</small></b><i>' + BEAN_MARK + esc(t('coffee')) + '</i></span>' +
          '<span class="rd-arrow" aria-hidden="true">→</span>' +
          '<span><b>' + num(r.water) + '<small>g</small></b><i>' + ICON.drop + esc(t('water')) + '</i></span>' +
        '</div>' +
        '<button type="button" class="rd-step-btn" data-action="dose-step" data-d="1" aria-label="' + esc(t('More coffee')) + '">' + ICON.plus + '</button>' +
      '</div>' +
      '<p class="rd-dose-note">' + (scaledNow
        ? esc(t('Scaled for this brew only — the recipe keeps')) + ' ' + num(saved.dose, ' g') + '. ' +
          '<button type="button" class="rd-reset" data-action="dose-reset">' + esc(t('Reset')) + '</button>'
        : esc(t('Change the dose and every pour below rescales.'))) + '</p>' +
    '</section>';
  } else {
    doseCard = '<section class="rd-dose is-static"><div class="rd-dose-nums' + doseNumsSize(r) + '">' +
      (Number(r.dose) > 0 ? '<span><b>' + num(r.dose) + '<small>g</small></b><i>' + BEAN_MARK + esc(t('coffee')) + '</i></span>' : '') +
      (r.water !== '' && r.water != null ? '<span><b>' + num(r.water) + '<small>g</small></b><i>' + ICON.drop + esc(t('water')) + '</i></span>' : '') +
    '</div></section>';
  }

  var tiles = '';
  if (r.temp !== '' && r.temp != null) tiles += '<div class="rd-tile"><span class="k">' + esc(t('Water')) + '</span><span class="v">' + num(r.temp) + ' °C</span></div>';
  if (r.brewTime) tiles += '<div class="rd-tile"><span class="k">' + esc(t('Time')) + '</span><span class="v">' + esc(String(r.brewTime).replace('~', '')) + '</span></div>';
  if (gr || r.grindSize) tiles += '<div class="rd-tile"><span class="k">' + esc(gr ? gr.name : t('Grind')) + '</span><span class="v is-text">' + esc(r.grindSize || '—') + '</span></div>';

  var html = '<div class="detail rd">' +
    '<div class="rd-top">' +
      '<a class="rd-btn glass" data-glass="4" href="#/" aria-label="' + esc(t('Back')) + '">' + ICON.back + '</a>' +
      '<span class="rd-gap"></span>' +
      '<button class="rd-btn glass fav' + (r.fav ? ' on' : '') + '" data-glass="4" data-action="fav" data-id="' + esc(r.id) + '" aria-label="' + esc(t('Toggle favourite')) + '">' + iconStar(r.fav) + '</button>' +
      '<div class="menu-holder detail-more">' +
        '<button class="rd-btn glass" data-glass="4" data-action="toggle-detail-menu" aria-haspopup="true" aria-expanded="false" aria-label="' + esc(t('More actions')) + '">' + ICON.more + '</button>' +
        '<div class="menu" id="detailMenu" hidden>' +
          '<button data-action="edit" data-id="' + esc(r.id) + '">' + esc(t('Edit')) + '</button>' +
          '<button data-action="duplicate" data-id="' + esc(r.id) + '">' + esc(t('Duplicate')) + '</button>' +
          '<div class="menu-sep"></div>' +
          '<button class="danger" data-action="delete" data-id="' + esc(r.id) + '">' + esc(t('Delete recipe')) + '</button>' +
        '</div>' +
      '</div>' +
    '</div>' +

    // Two columns on a wide screen: what you brew with on the left, how to
    // brew it on the right. On a phone they simply stack.
    '<div class="rd-cols"><div class="rd-main">' +
    '<div class="rd-chips">' +
      (me ? '<span class="rd-chip">' + brewerIcon(me) + esc(me.name) + '</span>' : '') +
      (st ? '<span class="rd-chip">' + esc(st.name) + '</span>' : '') +
    '</div>' +
    bagLabelHTML(r, c, roaster) +

    doseCard +
    (tiles ? '<div class="rd-tiles">' + tiles + '</div>' : '') +
    '</div><div class="rd-side">' +

    '<h2 class="rd-h2">' + esc(t(steps.length ? 'Pouring steps' : 'How to brew it')) + '</h2>' +
    (steps.length
      ? '<ol class="rd-steps">' + stepsF4HTML(steps) + '</ol>' +
        (styleDriven ? '<p class="rd-hint">' + esc(stepsCaption(r)) + '</p>' : '')
      : styleDriven
        ? '<p class="rd-hint">' + esc(noStepsMessage(r)) + '</p>'
        : '<p class="rd-hint">' + esc(t('No steps recorded —')) + ' <a href="#" data-action="edit" data-id="' + esc(r.id) + '">' + esc(t('add them')) + '</a>.</p>') +

    (st && st.notes ? '<div class="rd-note"><span class="k">' + esc(t('About this style')) + '</span><p>' + esc(t(st.notes)) + '</p></div>' : '') +
    (r.notes ? '<div class="rd-note"><span class="k">' + esc(t('Personal notes')) + '</span><p>' + esc(r.notes) + '</p></div>' : '') +
    dialInHTML(r) +
    (specs ? '<h2 class="rd-h2">' + esc(t('Details')) + '</h2><dl class="rd-specs">' + specs + '</dl>' : '') +
  '</div></div></div>' +
    // A sibling of .detail, not a child: .detail animates on entry, and an
    // element with a transform is a containing block for fixed descendants.
    '<div class="detail-bar rd-bar glass" data-glass="6">' +
      (timerPlan(r)
        ? '<button class="rd-brew" data-action="timer" data-id="' + esc(r.id) + '">' +
            '<span>' + esc(t('Start brewing')) + '</span>' +
            '<span class="rd-brew-end">' + (timerPlan(r).total ? '<span class="rd-brew-time">' + esc(mmss(timerPlan(r).total)) + '</span>' : '') +
              '<span class="rd-brew-disc">' + ICON.play + '</span></span>' +
          '</button>'
        : '<span class="detail-bar-note">' + esc(t('Add a brew time or pouring steps to time this one.')) + '</span>') +
      '<button class="rd-btn rd-edit" data-action="edit" data-id="' + esc(r.id) + '" aria-label="' + esc(t('Edit')) + '">' + ICON.edit + '</button>' +
    '</div>';

  view.innerHTML = html;
  markSeen(r.id);
  if (!keepScroll) window.scrollTo(0, 0);
  glassAll(view);
}

/* ---------------------------------------------------------
   7b. Brew timer

   A stopwatch drawn as one closed ring: the whole circle is the
   recipe's brew time, and each pouring step owns the slice of arc
   it stays on screen for — so the plan is readable at a glance
   before the timer even starts, and the sweeping progress arc
   shows how far through the brew you are.
   --------------------------------------------------------- */


// Times here are free-form ("3:15", "~0:28", "3:10–3:15"), so take the first
// m:ss found — for a range that's the lower bound, which is the one worth
// counting up to.
/* A time typed as digits only, filling m:ss from the right like a
   microwave, colon always there: 3 → 0:03, 34 → 0:34, 345 → 3:45,
   1230 → 12:30. Nobody has to find the colon on a phone keypad. A leading
   ~ (an approximate time) is kept. Leaving the field carries seconds past
   59 into the minutes (3:90 → 4:30). */
function timeDigits(v) {
  return String(v || '').replace(/\D/g, '').replace(/^0+/, '').slice(0, 4);
}
function formatTyped(approx, digits) {
  if (!digits) return '';
  var p = ('000' + digits).slice(-Math.max(3, digits.length));
  return approx + Number(p.slice(0, -2)) + ':' + p.slice(-2);
}
/* Every time box — a recipe's total brew time, a style's step times —
   carries data-time and is handled here, once for the whole page, so rows
   rebuilt after adding or moving a step need nothing wired up again. The
   digits as last seen are kept on the box itself. */
document.addEventListener('input', function (ev) {
  var input = ev.target;
  if (!input.hasAttribute || !input.hasAttribute('data-time')) return;
  var approx = /^\s*~/.test(input.value) ? '~' : '';
  var digits = timeDigits(input.value);
  // A delete that only took the colon still takes the last digit, or
  // the colon would come straight back.
  if (ev.inputType && ev.inputType.indexOf('delete') === 0 && digits === input.dataset.digits) digits = digits.slice(0, -1);
  input.dataset.digits = digits;
  var typing = !ev.inputType || ev.inputType.indexOf('delete') !== 0;
  // A first 0 shows as 0:00, so the key press doesn't look ignored.
  var next = formatTyped(approx, digits) || (typing && /\d/.test(input.value) ? approx + '0:00' : approx);
  if (next !== input.value) {
    input.value = next;
    input.setSelectionRange(next.length, next.length);
  }
});
document.addEventListener('focusout', function (ev) {
  var input = ev.target;
  if (!input.hasAttribute || !input.hasAttribute('data-time')) return;
  var m = input.value.match(/^(~?)(\d+):(\d\d)$/);
  if (!m || Number(m[3]) < 60) return;
  input.value = m[1] + mmss(Number(m[2]) * 60 + Number(m[3]));
  input.dataset.digits = timeDigits(input.value);
});

function secondsOf(v) {
  var s = String(v == null ? '' : v);
  var m = s.match(/(\d+):([0-5]\d)/);
  if (m) return parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
  m = s.match(/\d+/);
  return m ? parseInt(m[0], 10) : null;
}

function timerPlan(r) {
  var steps = effectiveSteps(r).map(function (s) {
    return { at: secondsOf(s.t), label: s.label || '', water: Number(s.water) || 0, pour: Number(s.pour) || 0 };
  }).filter(function (s) { return s.at !== null; });
  steps.sort(function (a, b) { return a.at - b.at; });

  var brew = secondsOf(r.brewTime);
  var last = steps.length ? steps[steps.length - 1].at : 0;
  // The ring has to close *after* the final pour — a recipe whose recorded
  // brew time is shorter than its own schedule gets padded rather than
  // truncated, so no step ends up with zero arc.
  var total = (brew && brew > last) ? brew : (steps.length ? last + 45 : brew);
  if (!total) return null;

  var segs = [];
  if (!steps.length) {
    // Espresso and the like: no pour schedule, so the ring is the shot.
    var ty0 = methodType(findIn('method', r.methodId));
    segs.push({ start: 0, end: total, water: 0,
      label: ty0 === 'Moka pot' ? 'Brew on the stove; take it off at the first gurgle.'
        : ty0 === 'Immersion' || ty0 === 'Cold brew' ? 'Let it steep.'
        : ty0 === 'Espresso' || !ty0 ? 'Pull the shot.' : 'Brew.' });
  } else {
    if (steps[0].at > 0) segs.push({ start: 0, end: steps[0].at, label: 'Get set up.', water: 0 });
    steps.forEach(function (s, i) {
      segs.push({
        start: s.at,
        end: i + 1 < steps.length ? steps[i + 1].at : total,
        label: s.label,
        water: s.water,
        pour: s.pour
      });
    });
  }
  // Running water totals, so the timer can show grams poured against the
  // target the way v3's BrewTimer does.
  var run = 0;
  segs.forEach(function (s) { s.from = run; run += s.water || 0; s.upto = run; });
  return { total: total, segs: segs, water: run };
}

// v3 zero-pads the timer's clock (02:05, not 2:05) so the digits never
// shift width mid-brew. Only the timer uses this; mmss stays elsewhere.
function mmss2(sec) {
  var n = Math.max(0, Math.floor(sec));
  return String(Math.floor(n / 60)).padStart(2, '0') + ':' + String(n % 60).padStart(2, '0');
}

var timer = null;

/* ---- brewing cues -------------------------------------------------
   A brew timer you have to watch is barely a timer: the whole point of
   the ring, the countdown and the wake lock is to let you keep your eyes
   on the bed and one hand on the kettle. So each step boundary is
   announced three ways at once — a tone, a buzz, and a live-region
   update — because at any given moment one of those is unavailable:
   the phone is face-down, or on silent, or its owner is using a screen
   reader. A soft tone lands three seconds early as a "get ready", the
   firmer one on the boundary itself.

   Tones are synthesized with the Web Audio API rather than shipped as
   files, which keeps the app's no-build, no-assets shape intact. */
var timerMuted = (function () {
  try { return localStorage.getItem('brewTimerMuted') === '1'; } catch (e) { return false; }
})();
var timerAudioCtx = null;

function saveTimerMuted() {
  try { localStorage.setItem('brewTimerMuted', timerMuted ? '1' : '0'); } catch (e) { /* private mode */ }
}

// Browsers only allow audio to start from a user gesture, so this is called
// from Start/Resume and from unmuting — never on load.
function timerAudio() {
  if (timerMuted) return null;
  try {
    var Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    if (!timerAudioCtx) {
      // iPhones silence Web Audio entirely when the ringer switch is off,
      // which is exactly how a phone sitting on a kitchen counter tends to
      // be. Declaring the page as playback audio opts out of that (Safari
      // 16.4+); without it the timer is inaudible on the device it was
      // built for, with no error to explain why.
      try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (e) { /* older Safari */ }
      timerAudioCtx = new Ctx();
      // A single silent buffer completes the unlock on iOS, which otherwise
      // reports a running context that produces nothing.
      try {
        var src = timerAudioCtx.createBufferSource();
        src.buffer = timerAudioCtx.createBuffer(1, 1, 22050);
        src.connect(timerAudioCtx.destination);
        src.start(0);
      } catch (e) { /* priming is best-effort */ }
    }
    // Re-checked on every cue, not just at unlock: iOS suspends the context
    // whenever the app is backgrounded, and a brew outlasts a glance away.
    if (timerAudioCtx.state !== 'running') timerAudioCtx.resume();
    return timerAudioCtx;
  } catch (e) { return null; }
}

function timerTone(freq, dur, peak, delay) {
  var ctx = timerAudio();
  if (!ctx) return;
  try {
    var t0 = ctx.currentTime + (delay || 0);
    var osc = ctx.createOscillator();
    var gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, t0);
    // Short attack, exponential tail — a soft mallet rather than a beep.
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.linearRampToValueAtTime(peak, t0 + 0.014);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(t0);
    osc.stop(t0 + dur + 0.03);
  } catch (e) { /* audio unavailable — the buzz and live region still fire */ }
}

function timerBuzz(pattern) {
  if (timerMuted) return;
  try { if (navigator.vibrate) navigator.vibrate(pattern); } catch (e) { /* unsupported */ }
}

function timerCue(kind) {
  if (timerMuted) return;
  if (kind === 'warn') {
    timerTone(620, 0.11, 0.055);
    timerBuzz(60);
  } else if (kind === 'step') {
    timerTone(880, 0.16, 0.10);
    timerTone(1175, 0.18, 0.085, 0.10);
    timerBuzz(120);
  } else if (kind === 'done') {
    timerTone(880, 0.18, 0.10);
    timerTone(1175, 0.18, 0.10, 0.16);
    timerTone(1568, 0.34, 0.11, 0.32);
    timerBuzz([120, 70, 200]);
  }
}

// Fired from the animation loop, so only ever while the brew is running.
function timerRunCues() {
  var plan = timer.plan, e = timer.elapsed, i = 0, k;
  for (k = 0; k < plan.segs.length; k++) if (e >= plan.segs[k].start) i = k;

  if (timer.cueSeg == null) timer.cueSeg = i;
  if (i !== timer.cueSeg) {
    timer.cueSeg = i;
    timer.warned = false;
    timerCue('step');
  }

  var left = plan.segs[i].end - e;
  if (!timer.warned && left > 0 && left <= 3) {
    timer.warned = true;
    timerCue('warn');
  }
}

// The whole brew as one thin ring around the pause button.
var TM_R = 47, TM_C = 2 * Math.PI * TM_R;
// A cup with steam, for the end of the brew.
var DONE_CUP = '<svg viewBox="0 0 72 64" fill="none" stroke-linecap="round">' +
  '<path class="dc-steam" d="M26 4c-3 4-3 7 0 11M36 2c-3 4-3 7 0 11M46 4c-3 4-3 7 0 11"/>' +
  '<path class="dc-cup" d="M14 24h40v14a16 16 0 0 1-16 16h-8a16 16 0 0 1-16-16z"/>' +
  '<path class="dc-cup" d="M54 29h4a6 6 0 0 1 0 12h-5"/>' +
  '<path class="dc-coffee" d="M17 28h34"/><path class="dc-saucer" d="M8 60h56"/></svg>';
var TM_PAUSE = '<svg viewBox="0 0 24 24" class="ico ico-fill"><rect x="6.5" y="5" width="3.5" height="14" rx="1"/><rect x="14" y="5" width="3.5" height="14" rx="1"/></svg>';

/* ---- brew animation ----
   The timer's illustration, drawn on a canvas from a small model of the
   brew, and always as a pure function of the elapsed time — so pause,
   skip and restart show exactly the right moment.

   Pour-over: each pour adds water at its own rate (over its `pour`
   seconds, or at about 6 g a second when the step doesn't say); the dry bed soaks up about twice
   the dose first; what stands in the cone drains through the bed at
   k·√held, so a full cone runs fast and the end trickles. Drops fall from
   the tip into a glass server that fills, and steams once warm.

   Espresso: pre-infusion with nothing coming out, drops swelling at the
   spouts, two tiger-striped streams, then thinning and paling as the shot
   blondes. The app keeps no yield, so the cup fills towards a 1:2 shot. */
var ANIM_W = 300, ANIM_H = 310;

function animEase(k) { k = Math.max(0, Math.min(1, k)); return k * k * (3 - 2 * k); }
function animLerp(a, b, k) { return a + (b - a) * k; }
function animRnd(i) { var x = Math.sin(i * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); }
function animMix(c1, c2, k) {
  var a = parseInt(c1.slice(1), 16), b = parseInt(c2.slice(1), 16);
  return 'rgb(' + Math.round(animLerp(a >> 16, b >> 16, k)) + ',' + Math.round(animLerp((a >> 8) & 255, (b >> 8) & 255, k)) + ',' +
    Math.round(animLerp(a & 255, b & 255, k)) + ')';
}
function animRoundRect(ctx, x, y, w, h, r) {
  ctx.moveTo(x + r, y); ctx.lineTo(x + w - r, y); ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r); ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h); ctx.quadraticCurveTo(x, y + h, x, y + h - r); ctx.lineTo(x, y + r); ctx.quadraticCurveTo(x, y, x + r, y);
}

function animHTML(label) {
  return '<div class="tm-anim"><canvas role="img" aria-label="' + esc(label) + '"></canvas></div>';
}

function pourModel(plan, dose) {
  var pours = [];
  plan.segs.forEach(function (sg) {
    if (!sg.water) return;
    var len = sg.end - sg.start;
    pours.push({ at: sg.start, g: sg.water, dur: Math.min(sg.pour || Math.max(6, sg.water / 6), len), upto: sg.upto });
  });
  var water = plan.water, absorb = Math.min((Number(dose) || water / 16) * 2, pours.length ? pours[0].g * 0.8 : 0);
  var k = 0.29 * Math.sqrt(water / 250);
  var dt = 0.05, n = Math.ceil(plan.total / dt) + 1, held = [], out = [], soaked = [], rate = [], drops = [];
  var h = 0, o = 0, s = 0, next = 1.4;
  for (var i = 0; i < n; i++) {
    var tt = i * dt, inflow = 0;
    pours.forEach(function (q) { if (tt >= q.at && tt < q.at + q.dur) inflow += q.g / q.dur; });
    var add = inflow * dt, soak = Math.min(add, absorb - s);
    s += soak; h += add - soak;
    var r = h > 0 ? Math.min(h / dt, k * Math.sqrt(h)) : 0;
    h -= r * dt; o += r * dt;
    while (o >= next) { drops.push(tt); next += 1.4; }
    held.push(h); out.push(o); soaked.push(s); rate.push(r);
  }
  return { kind: 'pour', dt: dt, pours: pours, water: water, absorb: absorb, held: held, out: out, soaked: soaked, rate: rate, drops: drops,
    bloomEnd: pours.length > 1 ? pours[1].at : plan.total };
}

function shotProfile(u) {       // flow over a 28 s shot, by its own clock
  if (u < 6) return 0;
  if (u < 9) return animLerp(0.15, 1.2, animEase((u - 6) / 3));
  if (u < 24) return animLerp(1.2, 1.75, animEase((u - 9) / 5));
  return animLerp(1.75, 0.9, animEase((u - 24) / 4));
}
function shotModel(plan, dose) {
  var T = plan.total, dt = 0.02, n = Math.ceil(T / dt) + 1, cum = [], y = 0;
  for (var i = 0; i < n; i++) { cum.push(y); y += shotProfile(i * dt / T * 28) * dt; }
  var yieldG = (Number(dose) || 18) * 2, scale = y ? yieldG / y : 0;
  return { kind: 'shot', dt: dt, total: T, yieldG: yieldG, cum: cum.map(function (v) { return v * scale; }) };
}

function animAt(arr, dt, tt) { return arr[Math.max(0, Math.min(arr.length - 1, Math.round(tt / dt)))]; }

function animColors() {
  var cs = getComputedStyle(document.documentElement);
  var dark = document.documentElement.getAttribute('data-theme') !== 'light';
  return {
    card: cs.getPropertyValue('--surface-card').trim(), sunken: cs.getPropertyValue('--surface-sunken').trim(),
    strong: cs.getPropertyValue('--border-strong').trim(), accent: cs.getPropertyValue('--text-accent').trim(),
    paper: dark ? 'rgba(237,235,231,.07)' : 'rgba(26,24,22,.04)', rib: dark ? 'rgba(237,235,231,.05)' : 'rgba(26,24,22,.06)',
    water: dark ? 'rgba(143,179,201,.9)' : 'rgba(91,143,176,.9)', glass: dark ? 'rgba(237,235,231,.75)' : 'rgba(26,24,22,.7)',
    steam: dark ? '237,235,231' : '107,103,95', wood: dark ? '#6B4A33' : '#8A6A4E', dark: dark
  };
}

function animDraw(e) {
  if (!timer || !timer.anim) return;
  var cv = timer.el.querySelector('.tm-anim canvas');
  if (!cv) return;
  var dpr = window.devicePixelRatio || 1, w = Math.round(cv.clientWidth * dpr), h = Math.round(cv.clientHeight * dpr);
  if (!w || !h) return;
  if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
  var ctx = cv.getContext('2d');
  ctx.setTransform(w / ANIM_W, 0, 0, h / ANIM_H, 0, 0);
  ctx.clearRect(0, 0, ANIM_W, ANIM_H);
  var theme = document.documentElement.getAttribute('data-theme');
  if (!timer.animCol || timer.animTheme !== theme) { timer.animCol = animColors(); timer.animTheme = theme; }
  var still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (timer.anim.kind === 'pour') drawPourAnim(ctx, e, timer.anim, timer.animCol, still);
  else if (timer.anim.kind === 'aero') drawAeroAnim(ctx, e, timer.anim, timer.animCol, still);
  else if (timer.anim.kind === 'immersion') drawImmersionAnim(ctx, e, timer.anim, timer.animCol, still);
  else if (timer.anim.kind === 'moka') drawMokaAnim(ctx, e, timer.anim, timer.animCol, still);
  else drawShotAnim(ctx, e, timer.anim, timer.animCol, still);
}

function drawPourAnim(ctx, tt, M, col, still) {
  var C = { top: 70, bot: 190, l0: 58, r0: 242, l1: 128, r1: 172 };
  function cx(y) { var k = (y - C.top) / (C.bot - C.top); return [animLerp(C.l0, C.l1, k), animLerp(C.r0, C.r1, k)]; }
  // Grams standing in the cone → surface height: a cone's volume grows
  // with the cube of its depth, so height goes with the cube root.
  function levelY(g) { var f = Math.cbrt(Math.max(0, Math.min(1, g / (M.water * 1.2)))); return C.bot - 14 - f * (C.bot - 14 - 80); }
  var pour = null; M.pours.forEach(function (q) { if (tt >= q.at && tt < q.at + q.dur) pour = q; });
  var held = animAt(M.held, M.dt, tt), wet = M.absorb ? animAt(M.soaked, M.dt, tt) / M.absorb : 1;
  var out = animAt(M.out, M.dt, tt), rate = animAt(M.rate, M.dt, tt), x, k;

  // Server, behind the cone's tip.
  var sx0 = 92, sx1 = 208, sTop = 222, sBot = 300;
  var sf = Math.max(0, Math.min(1, out / Math.max(1, M.water - M.absorb))), sy = sBot - 6 - sf * 58;
  var wav = function (xx) { return sy + Math.sin(xx * 0.12 + tt * 3) * (rate > 0.5 ? 1.2 : 0.4); };
  ctx.save(); ctx.beginPath(); animRoundRect(ctx, sx0, sTop, sx1 - sx0, sBot - sTop, 16); ctx.clip();
  if (out > 0.5) {
    var g1 = ctx.createLinearGradient(0, sy, 0, sBot); g1.addColorStop(0, '#7A4A2A'); g1.addColorStop(1, '#2E1A0F');
    ctx.fillStyle = g1; ctx.beginPath(); ctx.moveTo(sx0, sy);
    for (x = sx0; x <= sx1; x += 4) ctx.lineTo(x, wav(x));
    ctx.lineTo(sx1, sBot); ctx.lineTo(sx0, sBot); ctx.closePath(); ctx.fill();
    ctx.strokeStyle = 'rgba(201,162,122,.55)'; ctx.lineWidth = 1.5; ctx.beginPath();
    for (x = sx0; x <= sx1; x += 4) ctx[x === sx0 ? 'moveTo' : 'lineTo'](x, wav(x));
    ctx.stroke();
  }
  ctx.restore();
  ctx.strokeStyle = col.strong; ctx.lineWidth = 2; ctx.beginPath(); animRoundRect(ctx, sx0, sTop, sx1 - sx0, sBot - sTop, 16); ctx.stroke();
  ctx.fillStyle = 'rgba(255,255,255,.06)'; ctx.fillRect(sx0 + 8, sTop + 10, 5, sBot - sTop - 30);

  var steamA = Math.max(0, Math.min(1, (out - 40) / 60)) * (still ? 0.5 : 1);
  if (steamA > 0) {
    ctx.lineCap = 'round';
    for (var wv = 0; wv < 3; wv++) {
      ctx.strokeStyle = 'rgba(' + col.steam + ',' + (0.22 * steamA) + ')'; ctx.lineWidth = 3; ctx.beginPath();
      for (k = 0; k <= 12; k++) ctx[k ? 'lineTo' : 'moveTo'](130 + wv * 20 + Math.sin(tt * 0.9 + wv * 2.1 + k * 0.5) * (2 + k * 0.5), sTop - 4 - k * 2.6);
      ctx.stroke();
    }
  }

  // Drops from the tip, or a thin stream when it runs fast.
  ctx.fillStyle = '#5A3520';
  if (rate > 2.2) {
    ctx.strokeStyle = '#5A3520'; ctx.lineWidth = Math.max(1.5, Math.min(3.2, rate * 0.6));
    ctx.beginPath(); ctx.moveTo(150, 204); ctx.lineTo(150, sy); ctx.stroke();
  } else {
    M.drops.forEach(function (bt) {
      var age = tt - bt; if (age < 0 || age > 0.6) return;
      var y = 206 + 350 * age * age; if (y > sy) return;
      ctx.beginPath(); ctx.ellipse(150, y, 2.2, 3.2, 0, 0, Math.PI * 2); ctx.fill();
    });
  }

  // Cone and filter paper with faint spiral ribs.
  ctx.lineJoin = 'round'; ctx.fillStyle = col.card; ctx.strokeStyle = col.strong; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(C.l0 - 8, C.top - 4); ctx.lineTo(C.r0 + 8, C.top - 4); ctx.lineTo(C.r1 + 4, C.bot + 4);
  ctx.lineTo(C.r1 - 8, 204); ctx.lineTo(C.l1 + 8, 204); ctx.lineTo(C.l1 - 4, C.bot + 4); ctx.closePath(); ctx.fill(); ctx.stroke();
  ctx.fillStyle = col.paper; ctx.beginPath();
  ctx.moveTo(C.l0, C.top); ctx.lineTo(C.r0, C.top); ctx.lineTo(C.r1, C.bot); ctx.lineTo(C.l1, C.bot); ctx.closePath(); ctx.fill();
  ctx.save(); ctx.clip(); ctx.strokeStyle = col.rib; ctx.lineWidth = 1;
  for (var rb = -6; rb <= 6; rb++) { ctx.beginPath(); ctx.moveTo(150 + rb * 16, C.top); ctx.quadraticCurveTo(150 + rb * 9, 130, 150 + rb * 3.5, C.bot); ctx.stroke(); }

  // The bed darkens as it wets, and domes while it blooms.
  var B = M.bloomEnd, bloomK = tt < B ? animEase(tt / 6) * (1 - animEase((tt - (B - 15)) / 15)) : 0;
  var bedTop = C.bot - 18, b0 = cx(bedTop)[0], b1 = cx(bedTop)[1];
  ctx.fillStyle = animMix('#9C7A5A', '#3A2418', animEase(wet)); ctx.beginPath();
  ctx.moveTo(b0, bedTop); ctx.quadraticCurveTo(150, bedTop - 14 * bloomK, b1, bedTop);
  ctx.lineTo(C.r1, C.bot); ctx.lineTo(C.l1, C.bot); ctx.closePath(); ctx.fill();
  for (var gi = 0; gi < 70; gi++) {
    ctx.fillStyle = 'rgba(0,0,0,' + (0.18 + animRnd(gi + 7) * 0.2) + ')';
    ctx.fillRect(animLerp(b0 + 4, b1 - 4, animRnd(gi)), animLerp(bedTop + 2, C.bot - 1, animRnd(gi + 99)), 1.4, 1.4);
  }

  // Standing coffee under a moving surface, rippled where the pour lands.
  if (held > 0.4) {
    var ly = Math.min(levelY(held), bedTop - 2), lx = cx(ly), calm = pour ? 1.6 : 0.5;
    var surf = function (xx) { return ly + Math.sin(xx * 0.09 + tt * 4) * calm + Math.sin(xx * 0.23 - tt * 2.5) * calm * 0.5; };
    var g2 = ctx.createLinearGradient(0, ly, 0, bedTop); g2.addColorStop(0, 'rgba(154,107,69,.82)'); g2.addColorStop(1, 'rgba(74,43,24,.95)');
    ctx.fillStyle = g2; ctx.beginPath(); ctx.moveTo(lx[0], ly);
    for (x = lx[0]; x <= lx[1]; x += 3) ctx.lineTo(x, surf(x));
    ctx.lineTo(cx(bedTop)[1], bedTop); ctx.quadraticCurveTo(150, bedTop - 14 * bloomK, cx(bedTop)[0], bedTop); ctx.closePath(); ctx.fill();
    ctx.strokeStyle = 'rgba(217,185,143,.9)'; ctx.lineWidth = 2; ctx.beginPath();
    for (x = lx[0] + 2; x <= lx[1] - 2; x += 3) ctx[x === lx[0] + 2 ? 'moveTo' : 'lineTo'](x, surf(x));
    ctx.stroke();
    if (pour && !still) {
      var land = 150 + Math.sin((tt - pour.at) * 2.2) * 26 * animEase((tt - pour.at) / 1.5);
      for (var ri = 0; ri < 4; ri++) {
        var age = ((tt * 4 + ri) % 4) / 4;
        ctx.strokeStyle = 'rgba(232,210,180,' + (0.55 * (1 - age)) + ')'; ctx.lineWidth = 1.2;
        ctx.beginPath(); ctx.ellipse(land, ly + 1, 4 + age * 26, (4 + age * 26) * 0.22, 0, 0, Math.PI * 2); ctx.stroke();
      }
    }
  }
  // Bloom bubbles: gas leaving the fresh grounds.
  if (bloomK > 0.05 && !still) {
    for (var bi = 0; bi < 14; bi++) {
      var life = 1.6 + animRnd(bi) * 1.4, ph = ((tt + animRnd(bi + 3) * life) % life) / life;
      ctx.strokeStyle = 'rgba(217,185,143,' + (0.8 * bloomK * (1 - ph)) + ')'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.arc(animLerp(b0 + 10, b1 - 10, animRnd(bi + 11)), bedTop - 4 - 12 * bloomK - ph * 6, 1.5 + ph * 2.5, 0, Math.PI * 2); ctx.stroke();
    }
  }
  ctx.restore();
  ctx.strokeStyle = col.strong; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(C.l0 - 8, C.top - 4); ctx.lineTo(C.r0 + 8, C.top - 4); ctx.stroke();

  // This pour's target: where the coffee will stand when it is in — read
  // from the same model as the liquid, so the level meets the line.
  if (pour) {
    var ty = Math.min(levelY(animAt(M.held, M.dt, pour.at + pour.dur)), bedTop - 2), tx = cx(ty);
    ctx.setLineDash([4, 5]); ctx.strokeStyle = col.accent; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(tx[0] + 6, ty); ctx.lineTo(tx[1] - 6, ty); ctx.stroke(); ctx.setLineDash([]);
    ctx.fillStyle = col.accent; ctx.font = '500 12px "Albert Sans", sans-serif'; ctx.fillText(pour.upto + ' g', tx[1] + 2, ty + 4);
    // The kettle stream eases in and out, and circles as it pours.
    var into = tt - pour.at, k1 = animEase(into / 0.5) * (1 - animEase((into - pour.dur + 0.5) / 0.5));
    var lyNow = held > 0.4 ? Math.min(levelY(held), bedTop - 2) : bedTop - 10 * bloomK;
    var land2 = 150 + Math.sin(into * 2.2) * 26 * animEase(into / 1.5);
    ctx.strokeStyle = col.water; ctx.lineCap = 'round'; ctx.lineWidth = 3.2 * k1;
    ctx.beginPath(); ctx.moveTo(214, 0); ctx.bezierCurveTo(200, 20, land2 + 8, lyNow - 70, land2, lyNow); ctx.stroke();
    ctx.strokeStyle = 'rgba(255,255,255,.35)'; ctx.lineWidth = k1;
    ctx.beginPath(); ctx.moveTo(213, 2); ctx.bezierCurveTo(199, 22, land2 + 7, lyNow - 70, land2 - 0.6, lyNow - 2); ctx.stroke();
  }
}

/* AeroPress, side on: the chamber standing on a mug. Water goes in with
   the pour, the grounds darken and bubble; the plunger is set in to hold
   the brew; a swirl stirs the surface; then the press drives the seal
   down, the coffee streams through the cap into the mug, and the plunger
   ends with a hiss of air on the puck. The moments come from the
   recipe's steps — read from their wording, falling back to sensible
   defaults — so the drawing follows whatever schedule the recipe has.

   Inverted: a step that turns it upside down means it stands on its
   plunger, open end up, until a later step flips it onto the mug. */
function aeroModel(plan, dose, water) {
  var W = plan.water || Number(water) || 200;
  function find(re, from) {
    for (var i = from || 0; i < plan.segs.length; i++) if (re.test(plan.segs[i].label || '')) return plan.segs[i];
    return null;
  }
  var pours = [];
  plan.segs.forEach(function (sg) {
    if (!sg.water) return;
    var len = sg.end - sg.start;
    pours.push({ at: sg.start, g: sg.water, dur: sg.pour ? Math.min(sg.pour, len) : Math.min(10, len) });
  });
  if (!pours.length) {
    // Written steps carry no grams: the water goes in at the step that pours it.
    var wsg = find(/\bpour|water|despej|água|agua/i);
    pours.push(wsg ? { at: wsg.start, g: W, dur: Math.min(10, wsg.end - wsg.start) } : { at: 0, g: W, dur: 10 });
  }
  // "\bpress", so "AeroPress" in a step's wording isn't taken for the press.
  var ins = find(/plunger|seal|êmbolo|tampe/i), sw = find(/swirl|stir|gir|mex/i), pr = find(/\bpress|pression|empurr/i);
  var last = plan.segs[plan.segs.length - 1];
  var pressStart = pr ? pr.start : last.start, pressEnd = pr ? Math.min(pr.end, pr.start + 40) : plan.total;
  if (pressEnd - pressStart < 5) pressEnd = Math.min(plan.total, pressStart + 20);
  var M = {
    kind: 'aero', water: W, dose: Number(dose) || W / 16, pours: pours,
    // The plunger has to be in before the press, whatever order the steps imply.
    insertAt: Math.min(ins ? ins.start : pours[pours.length - 1].at + pours[pours.length - 1].dur + 3, Math.max(0, pressStart - 2)),
    swirlAt: sw ? sw.start : -1, pressStart: pressStart, pressEnd: pressEnd
  };
  var invI = -1;
  plan.segs.forEach(function (sg, i) { if (invI < 0 && /upside|invert|cabeça para baixo/i.test(sg.label || '')) invI = i; });
  if (invI >= 0) {
    var fl = find(/flip|vire|virar/i, invI + 1), cap = find(/\bcap\b|tampa/i, invI + 1);
    M.inverted = true;
    M.insertAt = 0;
    M.flipAt = fl ? fl.start : Math.max(0, pressStart - 2);
    M.flipEnd = Math.min(M.flipAt + 1.2, Math.max(M.flipAt, pressStart));
    M.capAt = cap && cap.start < M.flipAt ? cap.start : Math.max(0, M.flipAt - 3);
  }
  return M;
}

/* The inverted pose is the upright drawing turned half a turn about
   (150, 146): the chamber lands where it stood, flange and cap on top,
   plunger reaching down out of frame. The flip turns it back the other
   half and sets it on the mug, where drawAeroAnim takes over. The brew
   sits on the seal, so it is drawn in the turned frame too and rides the
   flip with the chamber. */
function drawAeroInverted(ctx, tt, M, col, still) {
  var cL = 106, cR = 194, cTop = 40, cBot = 196, puckTop = 184, sealY = cTop + 12;
  var poured = 0, pour = null;
  M.pours.forEach(function (q) {
    if (tt >= q.at + q.dur) poured += q.g;
    else if (tt >= q.at) { poured += q.g * (tt - q.at) / q.dur; pour = q; }
  });
  var flip = M.flipEnd > M.flipAt ? animEase((tt - M.flipAt) / (M.flipEnd - M.flipAt)) : 0;
  var turning = flip > 0;
  var depth = Math.min(1, poured / (M.water * 1.15)) * (puckTop - cTop - 22);
  var wet = Math.min(1, poured / Math.max(1, M.dose * 2));

  // The mug waits off to one side and slides under for the flip.
  var mL = 84, mR = 216, mTop = 214, mBot = 300;
  ctx.save(); ctx.globalAlpha = flip;
  ctx.translate((1 - flip) * 40, 0);
  ctx.strokeStyle = col.strong; ctx.lineWidth = 2; ctx.beginPath(); animRoundRect(ctx, mL, mTop, mR - mL, mBot - mTop, 14); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(mR, 232); ctx.bezierCurveTo(mR + 26, 232, mR + 26, 272, mR, 272); ctx.stroke();
  ctx.restore();

  ctx.save();
  ctx.translate(150, 146); ctx.rotate(Math.PI * (1 - flip)); ctx.translate(-150, -146);

  ctx.fillStyle = col.paper; ctx.fillRect(cL, cTop, cR - cL, cBot - cTop);
  // The brew, resting on the seal: dry grounds first, then the slurry.
  ctx.save(); ctx.beginPath(); ctx.rect(cL, cTop, cR - cL, cBot - cTop); ctx.clip();
  var base = sealY + 4;
  if (poured > 0.5) {
    var swirlK = !turning && M.swirlAt >= 0 && tt >= M.swirlAt && tt < M.swirlAt + 4 ? Math.sin((tt - M.swirlAt) / 4 * Math.PI) : 0;
    var amp = turning ? 0 : (pour ? 1.6 : 0.6) + swirlK * 4;
    var surf = function (xx) { return base + depth + Math.sin(xx * 0.1 + tt * (4 + swirlK * 6)) * amp; };
    var gl = ctx.createLinearGradient(0, base + depth, 0, base);
    gl.addColorStop(0, 'rgba(122,80,48,.92)'); gl.addColorStop(1, 'rgba(46,26,15,.97)');
    ctx.fillStyle = gl; ctx.beginPath(); ctx.moveTo(cL, base);
    for (var x = cL; x <= cR; x += 3) ctx.lineTo(x, surf(x));
    ctx.lineTo(cR, base); ctx.closePath(); ctx.fill();
    ctx.strokeStyle = 'rgba(217,185,143,.85)'; ctx.lineWidth = 2; ctx.beginPath();
    for (x = cL + 2; x <= cR - 2; x += 3) ctx[x === cL + 2 ? 'moveTo' : 'lineTo'](x, surf(x));
    ctx.stroke();
    var fizz = turning ? 0 : Math.max(0, 1 - Math.max(0, tt - (M.pours[0].at + M.pours[0].dur)) / 20);
    if (fizz > 0 && !still) {
      for (var bi = 0; bi < 12; bi++) {
        var life = 1.4 + animRnd(bi) * 1.2, ph = ((tt + animRnd(bi + 3) * life) % life) / life;
        ctx.strokeStyle = 'rgba(217,185,143,' + (0.7 * fizz * (1 - ph)) + ')'; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.arc(animLerp(cL + 8, cR - 8, animRnd(bi + 21)), base + depth - 8 + ph * 4, 1.4 + ph * 2, 0, Math.PI * 2); ctx.stroke();
      }
    }
  } else {
    ctx.fillStyle = animMix('#9C7A5A', '#3A2418', animEase(wet));
    ctx.fillRect(cL, base, cR - cL, cBot - puckTop);
  }
  ctx.restore();

  // Walls, marks (upside down, as they are on a real one), highlight.
  ctx.strokeStyle = col.glass; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(cL, cTop); ctx.lineTo(cL, cBot); ctx.moveTo(cR, cTop); ctx.lineTo(cR, cBot); ctx.stroke();
  ctx.lineWidth = 1; ctx.fillStyle = col.strong; ctx.font = '500 9px "Albert Sans", sans-serif';
  for (var mk = 1; mk <= 4; mk++) {
    var my = puckTop - mk * (puckTop - cTop - 22) / 4;
    ctx.strokeStyle = col.strong; ctx.beginPath(); ctx.moveTo(cR - 10, my); ctx.lineTo(cR - 2, my); ctx.stroke();
    ctx.fillText(String(mk), cR - 19, my + 3);
  }
  ctx.fillStyle = 'rgba(255,255,255,.07)'; ctx.fillRect(cL + 6, cTop + 6, 5, cBot - cTop - 16);

  // Flange, and the cap once it is screwed on (it comes down from above).
  ctx.fillStyle = col.card; ctx.strokeStyle = col.strong; ctx.lineWidth = 2; ctx.lineJoin = 'round';
  ctx.beginPath(); animRoundRect(ctx, cL - 18, cBot, cR - cL + 36, 8, 3); ctx.fill(); ctx.stroke();
  if (tt >= M.capAt) {
    var capIn = animEase((tt - M.capAt) / 0.8);
    ctx.fillStyle = col.sunken; ctx.globalAlpha = capIn;
    ctx.beginPath(); animRoundRect(ctx, cL + 6, cBot + 8 + (1 - capIn) * 24, cR - cL - 12, 6, 2); ctx.fill(); ctx.stroke();
    ctx.globalAlpha = 1;
  }

  // The plunger, seated a few rings in.
  ctx.fillStyle = col.card; ctx.strokeStyle = col.strong; ctx.lineWidth = 2;
  ctx.beginPath(); animRoundRect(ctx, cL + 6, sealY - 150, cR - cL - 12, 150, 4); ctx.fill(); ctx.stroke();
  ctx.beginPath(); animRoundRect(ctx, cL - 4, sealY - 158, cR - cL + 8, 10, 4); ctx.fill(); ctx.stroke();
  ctx.fillStyle = col.dark ? '#2A2723' : '#3F3B36'; ctx.beginPath(); animRoundRect(ctx, cL + 1, sealY - 6, cR - cL - 2, 8, 3); ctx.fill();
  ctx.restore();

  // Kettle stream into the open top (screen y of the surface is 292 − its turned y).
  if (pour && !turning) {
    var into = tt - pour.at, k1 = animEase(into / 0.5) * (1 - animEase((into - pour.dur + 0.5) / 0.5));
    var land = 150 + Math.sin(into * 2.2) * 18, top = 292 - (base + depth);
    ctx.strokeStyle = col.water; ctx.lineCap = 'round'; ctx.lineWidth = 3.2 * k1;
    ctx.beginPath(); ctx.moveTo(220, 0); ctx.bezierCurveTo(204, 12, land + 6, top - 40, land, top); ctx.stroke();
  }
}

function drawAeroAnim(ctx, tt, M, col, still) {
  if (M.inverted && tt < M.flipEnd) return drawAeroInverted(ctx, tt, M, col, still);
  var cL = 106, cR = 194, cTop = 40, cBot = 196, puckTop = 184;
  // Water poured so far.
  var poured = 0, pour = null;
  M.pours.forEach(function (q) {
    if (tt >= q.at + q.dur) poured += q.g;
    else if (tt >= q.at) { poured += q.g * (tt - q.at) / q.dur; pour = q; }
  });
  var fillFrac = Math.min(1, poured / (M.water * 1.15));
  var press = M.pressEnd > M.pressStart ? animEase((tt - M.pressStart) / (M.pressEnd - M.pressStart)) : 0;
  var liquidTop0 = puckTop - fillFrac * (puckTop - cTop - 22);
  var plungerIn = tt >= M.insertAt;
  var sealY = plungerIn ? animLerp(Math.min(liquidTop0 - 6, cTop + 12), puckTop - 2, press) : null;
  var liquidTop = plungerIn ? Math.max(liquidTop0, sealY + 4) : liquidTop0;
  var absorbed = Math.min(M.dose * 2, poured);
  var mugG = (poured - absorbed) * press;
  var wet = Math.min(1, poured / Math.max(1, M.dose * 2));

  // Mug.
  var mL = 84, mR = 216, mTop = 214, mBot = 300;
  var mLevel = mBot - 6 - Math.min(1, mugG / (M.water * 1.05)) * (mBot - mTop - 16);
  ctx.save(); ctx.beginPath(); animRoundRect(ctx, mL, mTop, mR - mL, mBot - mTop, 14); ctx.clip();
  if (mugG > 0.5) {
    var gm = ctx.createLinearGradient(0, mLevel, 0, mBot); gm.addColorStop(0, '#7A4A2A'); gm.addColorStop(1, '#2E1A0F');
    ctx.fillStyle = gm; ctx.beginPath(); ctx.moveTo(mL, mLevel);
    for (var x = mL; x <= mR; x += 4) ctx.lineTo(x, mLevel + Math.sin(x * 0.12 + tt * 4) * (press > 0 && press < 1 ? 1.2 : 0.4));
    ctx.lineTo(mR, mBot); ctx.lineTo(mL, mBot); ctx.closePath(); ctx.fill();
  }
  ctx.restore();
  ctx.strokeStyle = col.strong; ctx.lineWidth = 2; ctx.beginPath(); animRoundRect(ctx, mL, mTop, mR - mL, mBot - mTop, 14); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(mR, 232); ctx.bezierCurveTo(mR + 26, 232, mR + 26, 272, mR, 272); ctx.stroke();

  // The stream through the cap while pressing.
  if (press > 0.02 && press < 0.99) {
    ctx.strokeStyle = '#5A3520'; ctx.lineWidth = 2.6; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(150, 206); ctx.lineTo(150 + Math.sin(tt * 12) * 0.4, mLevel); ctx.stroke();
  }

  // Chamber: a clear tube with its flange resting on the mug.
  ctx.fillStyle = col.card; ctx.strokeStyle = col.strong; ctx.lineWidth = 2; ctx.lineJoin = 'round';
  ctx.beginPath(); animRoundRect(ctx, cL - 18, cBot, cR - cL + 36, 8, 3); ctx.fill(); ctx.stroke();
  ctx.fillStyle = col.sunken; ctx.beginPath(); animRoundRect(ctx, cL + 6, cBot + 8, cR - cL - 12, 6, 2); ctx.fill(); ctx.stroke();
  ctx.fillStyle = col.paper; ctx.fillRect(cL, cTop, cR - cL, cBot - cTop);

  // Inside: grounds settle as a puck; the slurry above is dark and bubbly.
  ctx.save(); ctx.beginPath(); ctx.rect(cL, cTop, cR - cL, cBot - cTop); ctx.clip();
  if (poured > 0.5) {
    var swirlK = M.swirlAt >= 0 && tt >= M.swirlAt && tt < M.swirlAt + 4 ? Math.sin((tt - M.swirlAt) / 4 * Math.PI) : 0;
    var amp = (pour ? 1.6 : 0.6) + swirlK * 4;
    var surf = function (xx) { return liquidTop + Math.sin(xx * 0.1 + tt * (4 + swirlK * 6)) * amp + (xx - 150) * 0.06 * swirlK * Math.sin(tt * 5); };
    var gl = ctx.createLinearGradient(0, liquidTop, 0, puckTop);
    gl.addColorStop(0, 'rgba(122,80,48,.92)'); gl.addColorStop(1, 'rgba(46,26,15,.97)');
    ctx.fillStyle = gl; ctx.beginPath(); ctx.moveTo(cL, plungerIn ? liquidTop : surf(cL));
    for (x = cL; x <= cR; x += 3) ctx.lineTo(x, plungerIn && press > 0 ? liquidTop : surf(x));
    ctx.lineTo(cR, puckTop); ctx.lineTo(cL, puckTop); ctx.closePath(); ctx.fill();
    if (!(plungerIn && press > 0)) {
      ctx.strokeStyle = 'rgba(217,185,143,.85)'; ctx.lineWidth = 2; ctx.beginPath();
      for (x = cL + 2; x <= cR - 2; x += 3) ctx[x === cL + 2 ? 'moveTo' : 'lineTo'](x, surf(x));
      ctx.stroke();
    }
    // Fresh grounds release gas for the first moments after the pour.
    var fizz = Math.max(0, 1 - Math.max(0, tt - (M.pours[0].at + M.pours[0].dur)) / 20) * (press > 0 ? 0 : 1);
    if (fizz > 0 && !still) {
      for (var bi = 0; bi < 12; bi++) {
        var life = 1.4 + animRnd(bi) * 1.2, ph = ((tt + animRnd(bi + 3) * life) % life) / life;
        ctx.strokeStyle = 'rgba(217,185,143,' + (0.7 * fizz * (1 - ph)) + ')'; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.arc(animLerp(cL + 8, cR - 8, animRnd(bi + 21)), liquidTop + 4 + ph * 4, 1.4 + ph * 2, 0, Math.PI * 2); ctx.stroke();
      }
    }
  }
  ctx.fillStyle = animMix('#9C7A5A', '#3A2418', animEase(wet));
  ctx.fillRect(cL, puckTop, cR - cL, cBot - puckTop);
  for (var gi = 0; gi < 50; gi++) {
    ctx.fillStyle = 'rgba(0,0,0,' + (0.2 + animRnd(gi + 7) * 0.2) + ')';
    ctx.fillRect(animLerp(cL + 2, cR - 3, animRnd(gi)), animLerp(puckTop + 1, cBot - 2, animRnd(gi + 99)), 1.4, 1.4);
  }
  ctx.restore();
  // Tube walls, number marks, and a highlight down the glass.
  ctx.strokeStyle = col.glass; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(cL, cTop); ctx.lineTo(cL, cBot); ctx.moveTo(cR, cTop); ctx.lineTo(cR, cBot); ctx.stroke();
  ctx.lineWidth = 1; ctx.fillStyle = col.strong; ctx.font = '500 9px "Albert Sans", sans-serif';
  for (var mk = 1; mk <= 4; mk++) {
    var my = puckTop - mk * (puckTop - cTop - 22) / 4;
    ctx.strokeStyle = col.strong; ctx.beginPath(); ctx.moveTo(cR - 10, my); ctx.lineTo(cR - 2, my); ctx.stroke();
    ctx.fillText(String(mk), cR - 19, my + 3);
  }
  ctx.fillStyle = 'rgba(255,255,255,.07)'; ctx.fillRect(cL + 6, cTop + 6, 5, cBot - cTop - 16);

  // The plunger: seal in the tube, body above it, and the cap on top.
  if (plungerIn) {
    var drop = animEase((tt - M.insertAt) / 0.8);
    var sY = animLerp(cTop - 30, sealY, drop);
    ctx.fillStyle = col.card; ctx.strokeStyle = col.strong; ctx.lineWidth = 2;
    ctx.beginPath(); animRoundRect(ctx, cL + 6, sY - 150, cR - cL - 12, 150, 4); ctx.fill(); ctx.stroke();
    ctx.beginPath(); animRoundRect(ctx, cL - 4, sY - 158, cR - cL + 8, 10, 4); ctx.fill(); ctx.stroke();
    ctx.fillStyle = col.dark ? '#2A2723' : '#3F3B36'; ctx.beginPath(); animRoundRect(ctx, cL + 1, sY - 6, cR - cL - 2, 8, 3); ctx.fill();
    // Air hissing through the puck as the press bottoms out.
    if (press > 0.92 && press < 1 && !still) {
      for (var hi = 0; hi < 8; hi++) {
        var hp = ((tt * 3 + animRnd(hi) * 3) % 1);
        ctx.fillStyle = 'rgba(232,210,180,' + (0.6 * (1 - hp)) + ')';
        ctx.beginPath(); ctx.arc(animLerp(cL + 10, cR - 10, animRnd(hi + 40)), puckTop - 2 - hp * 4, 1.2, 0, Math.PI * 2); ctx.fill();
      }
    }
  }

  // Kettle stream while the water goes in.
  if (pour && !plungerIn) {
    var into = tt - pour.at, k1 = animEase(into / 0.5) * (1 - animEase((into - pour.dur + 0.5) / 0.5));
    var land = 150 + Math.sin(into * 2.2) * 18;
    ctx.strokeStyle = col.water; ctx.lineCap = 'round'; ctx.lineWidth = 3.2 * k1;
    ctx.beginPath(); ctx.moveTo(220, 0); ctx.bezierCurveTo(204, 12, land + 6, liquidTop - 40, land, liquidTop); ctx.stroke();
  }

  // Steam once the mug has coffee in it.
  var sa = Math.max(0, Math.min(1, (mugG - 30) / 60)) * (still ? 0.5 : 1);
  if (sa > 0 && press >= 1) {
    for (var wv = 0; wv < 3; wv++) {
      ctx.strokeStyle = 'rgba(' + col.steam + ',' + 0.2 * sa + ')'; ctx.lineWidth = 3; ctx.beginPath();
      for (var k = 0; k <= 10; k++) ctx[k ? 'lineTo' : 'moveTo'](128 + wv * 22 + Math.sin(tt + wv * 2 + k * 0.6) * (1.5 + k * 0.4), mTop - 4 - k * 2.4);
      ctx.stroke();
    }
  }
}

/* French press (and any immersion brewer): a glass carafe in a frame.
   The water goes in and lifts the grounds into a crust; the brew steeps
   with the odd bubble; a stir or "break the crust" step sinks them; the
   press drives the mesh down, packing the grounds at the bottom and
   leaving clear coffee above it. Steps are read for those moments; with
   none named, the press is the last 20 s of the brew. */
function immersionModel(plan, dose, water) {
  var W = plan.water || Number(water) || 300;
  var pours = [];
  plan.segs.forEach(function (sg) {
    if (!sg.water) return;
    var len = sg.end - sg.start;
    pours.push({ at: sg.start, g: sg.water, dur: sg.pour ? Math.min(sg.pour, len) : Math.min(15, len) });
  });
  if (!pours.length) pours.push({ at: 0, g: W, dur: 15 });
  // The brewer's own name ("Add the coffee to the French press") isn't the press.
  function find(re) {
    for (var i = 0; i < plan.segs.length; i++) {
      if (re.test((plan.segs[i].label || '').replace(/french press|aeropress|prensa francesa/ig, ''))) return plan.segs[i];
    }
    return null;
  }
  var st = find(/stir|break|crust|skim|mex|quebr|crosta/i), pr = find(/plunge|press|pression|empurr|desç|release|drain|liber/i);
  var pressStart = pr ? pr.start : Math.max(0, plan.total - 20), pressEnd = pr ? Math.min(pr.end, pr.start + 25) : plan.total;
  if (pressEnd - pressStart < 4) pressEnd = Math.min(plan.total, pressStart + 15);
  return { kind: 'immersion', water: W, dose: Number(dose) || W / 15, pours: pours,
    stirAt: st ? st.start : -1, pressStart: pressStart, pressEnd: pressEnd };
}

function drawImmersionAnim(ctx, tt, M, col, still) {
  // The carafe sits low enough that the plunger's full rod fits above it:
  // the knob starts near the top of the frame and, fully pressed, still
  // rests above the lid.
  var L = 104, R = 196, top = 142, bot = 284, x, i;
  var ROD = bot - top - 2;
  var poured = 0, pour = null;
  M.pours.forEach(function (q) {
    if (tt >= q.at + q.dur) poured += q.g;
    else if (tt >= q.at) { poured += q.g * (tt - q.at) / q.dur; pour = q; }
  });
  var fill = Math.min(1, poured / (M.water * 1.12));
  var level = bot - 8 - fill * (bot - top - 26);
  var press = M.pressEnd > M.pressStart ? animEase((tt - M.pressStart) / (M.pressEnd - M.pressStart)) : 0;
  var stirred = M.stirAt >= 0 && tt >= M.stirAt;
  var sinceStir = stirred ? tt - M.stirAt : 0;
  var meshY = animLerp(top + 6, bot - 22, press);
  var steep = Math.max(0, tt - (M.pours[0].at + M.pours[0].dur));

  // Glass carafe: coffee body, grounds, then the frame around it.
  ctx.save(); ctx.beginPath(); animRoundRect(ctx, L, top, R - L, bot - top, 12); ctx.clip();
  if (poured > 0.5) {
    var body = animMix('#8A5A36', '#3A2418', Math.min(1, steep / 120));
    var g = ctx.createLinearGradient(0, level, 0, bot); g.addColorStop(0, body); g.addColorStop(1, '#24150C');
    ctx.fillStyle = g; ctx.beginPath(); ctx.moveTo(L, level);
    var amp = pour ? 1.6 : 0.5;
    for (x = L; x <= R; x += 3) ctx.lineTo(x, level + Math.sin(x * 0.1 + tt * 4) * amp);
    ctx.lineTo(R, bot); ctx.lineTo(L, bot); ctx.closePath(); ctx.fill();
    // Grounds: a floating crust until stirred or pressed, then sinking;
    // under the press, everything below the mesh packs into a bed.
    var crust = stirred ? Math.max(0, 1 - sinceStir / 3) : 1;
    for (i = 0; i < 90; i++) {
      var gx = animLerp(L + 4, R - 4, animRnd(i)), depth = animRnd(i + 40);
      var floatY = level + 2 + depth * 12;
      var sunkY = bot - 6 - animRnd(i + 80) * 14;
      var drift = stirred ? Math.min(1, sinceStir / (12 + animRnd(i + 3) * 30)) : Math.min(1, steep / 400) * 0.3;
      var gy = animLerp(floatY, sunkY, Math.max(drift, 1 - crust * (1 - drift)));
      if (press > 0) gy = Math.max(gy, Math.min(meshY + 3 + depth * 6, bot - 4));
      if (press >= 0.98) gy = bot - 4 - animRnd(i + 80) * 12;
      ctx.fillStyle = 'rgba(30,18,10,' + (0.55 + animRnd(i + 7) * 0.35) + ')';
      ctx.fillRect(gx, gy, 2, 2);
    }
    if (crust > 0.1 && !stirred && press === 0) {
      ctx.fillStyle = 'rgba(60,38,22,' + 0.75 * crust + ')'; ctx.fillRect(L, level - 1, R - L, 10);
      if (!still) {
        for (i = 0; i < 8; i++) {
          var life = 2 + animRnd(i) * 2, ph = ((tt + animRnd(i + 5) * life) % life) / life;
          ctx.strokeStyle = 'rgba(217,185,143,' + 0.7 * (1 - ph) + ')'; ctx.lineWidth = 1;
          ctx.beginPath(); ctx.arc(animLerp(L + 10, R - 10, animRnd(i + 9)), level - 1 - ph * 3, 1.3 + ph * 2, 0, Math.PI * 2); ctx.stroke();
        }
      }
    }
  }
  ctx.restore();
  ctx.strokeStyle = col.glass; ctx.lineWidth = 2; ctx.beginPath(); animRoundRect(ctx, L, top, R - L, bot - top, 12); ctx.stroke();
  ctx.fillStyle = 'rgba(255,255,255,.07)'; ctx.fillRect(L + 7, top + 8, 5, bot - top - 26);
  // Metal frame: bands top and bottom, and the handle.
  ctx.strokeStyle = col.strong; ctx.lineWidth = 3;
  ctx.beginPath(); ctx.moveTo(L - 4, top + 18); ctx.lineTo(R + 4, top + 18); ctx.moveTo(L - 4, bot - 14); ctx.lineTo(R + 4, bot - 14); ctx.stroke();
  ctx.lineWidth = 6; ctx.lineCap = 'round';
  ctx.beginPath(); ctx.moveTo(R + 4, top + 22); ctx.bezierCurveTo(R + 38, top + 24, R + 38, bot - 40, R + 4, bot - 34); ctx.stroke();
  // Lid, rod and the mesh plate.
  ctx.fillStyle = col.card; ctx.strokeStyle = col.strong; ctx.lineWidth = 2;
  ctx.beginPath(); animRoundRect(ctx, L - 6, top - 14, R - L + 12, 14, 5); ctx.fill(); ctx.stroke();
  var knobY = meshY - ROD;
  ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(150, meshY); ctx.lineTo(150, knobY + 6); ctx.stroke();
  ctx.fillStyle = col.sunken; ctx.beginPath(); ctx.arc(150, knobY, 8, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  if (poured > 0.5 || press > 0) {
    ctx.strokeStyle = col.strong; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(L + 3, meshY); ctx.lineTo(R - 3, meshY); ctx.stroke();
    ctx.lineWidth = 1; ctx.setLineDash([2, 3]); ctx.beginPath(); ctx.moveTo(L + 3, meshY + 3); ctx.lineTo(R - 3, meshY + 3); ctx.stroke(); ctx.setLineDash([]);
  }
  // Kettle stream while pouring.
  if (pour) {
    var into = tt - pour.at, k1 = animEase(into / 0.5) * (1 - animEase((into - pour.dur + 0.5) / 0.5));
    ctx.strokeStyle = col.water; ctx.lineCap = 'round'; ctx.lineWidth = 3.2 * k1;
    ctx.beginPath(); ctx.moveTo(228, 0); ctx.bezierCurveTo(214, 14, 166 + Math.sin(into * 2) * 12, level - 50, 160 + Math.sin(into * 2) * 12, level); ctx.stroke();
  }
}

/* Moka pot: an eight-sided aluminium pot on a burner, lid tipped open on
   its hinge so the top chamber can be watched. The base stays solid
   metal — the water in it is never seen, only its effect. About halfway
   through the brew time coffee wells up out of the column in the middle
   of the top chamber and its level climbs; near the end it pales and
   sputters, the gurgle that says take it off the heat. A moka recipe
   carries no pours, so the phases come from the brew time. */
function mokaModel(plan) {
  return { kind: 'moka', total: plan.total };
}

function drawMokaAnim(ctx, tt, M, col, still) {
  var u = tt / M.total;
  var flow = animEase((u - 0.5) / 0.38);
  var gurgle = u > 0.84 && u < 1 ? Math.sin((u - 0.84) / 0.16 * Math.PI) : 0;
  var on = u < 1, i, k;
  var metal = col.dark
    ? ['#3E3B38', '#8F8B85', '#CFCBC5', '#77736D', '#34312E']
    : ['#7E7A74', '#C9C5BF', '#F7F5F1', '#A9A49D', '#6B675F'];
  function metalFill(x0, x1) {
    var g = ctx.createLinearGradient(x0, 0, x1, 0);
    g.addColorStop(0, metal[0]); g.addColorStop(0.28, metal[1]); g.addColorStop(0.45, metal[2]);
    g.addColorStop(0.72, metal[3]); g.addColorStop(1, metal[4]);
    return g;
  }
  // Facet edges: the octagon's corners seen side on, as faint verticals.
  function facets(lt, rt, lb, rb, yt, yb) {
    ctx.strokeStyle = 'rgba(0,0,0,.16)'; ctx.lineWidth = 1;
    [0.18, 0.5, 0.82].forEach(function (f) {
      ctx.beginPath(); ctx.moveTo(animLerp(lt, rt, f), yt); ctx.lineTo(animLerp(lb, rb, f), yb); ctx.stroke();
    });
  }

  // Burner: a grate, and a ring of blue flames while it brews.
  ctx.strokeStyle = col.strong; ctx.lineWidth = 3; ctx.lineCap = 'round';
  ctx.beginPath(); ctx.moveTo(78, 296); ctx.lineTo(222, 296); ctx.stroke();
  if (on) {
    for (i = 0; i < 9; i++) {
      var fx = 106 + i * 11, fh = 9 + (still ? 0 : Math.sin(tt * 11 + i * 1.9) * 2.5) + (i % 2 ? 2 : 0);
      var gf = ctx.createLinearGradient(0, 296 - fh * 1.7, 0, 296);
      gf.addColorStop(0, 'rgba(110,170,220,0)'); gf.addColorStop(0.55, 'rgba(110,170,220,.75)'); gf.addColorStop(1, 'rgba(70,120,210,.95)');
      ctx.fillStyle = gf; ctx.beginPath(); ctx.moveTo(fx - 4, 296); ctx.quadraticCurveTo(fx - 1, 296 - fh, fx, 296 - fh * 1.7);
      ctx.quadraticCurveTo(fx + 1, 296 - fh, fx + 4, 296); ctx.closePath(); ctx.fill();
    }
  }

  // Base: solid, flaring towards the burner, with the safety valve.
  var bT = 206, bB = 288;
  ctx.fillStyle = metalFill(96, 204); ctx.strokeStyle = col.strong; ctx.lineWidth = 2; ctx.lineJoin = 'round';
  ctx.beginPath(); ctx.moveTo(110, bT); ctx.lineTo(190, bT); ctx.lineTo(204, bB - 6); ctx.lineTo(200, bB); ctx.lineTo(100, bB); ctx.lineTo(96, bB - 6); ctx.closePath();
  ctx.fill(); ctx.stroke(); facets(110, 190, 96, 204, bT, bB - 4);
  ctx.fillStyle = metal[1]; ctx.beginPath(); ctx.arc(122, 240, 5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  ctx.fillStyle = metal[4]; ctx.beginPath(); ctx.arc(122, 240, 2, 0, Math.PI * 2); ctx.fill();

  // Waist: the threaded joint between the two halves.
  ctx.fillStyle = metalFill(108, 192); ctx.beginPath(); animRoundRect(ctx, 108, 192, 84, 15, 3); ctx.fill(); ctx.stroke();
  ctx.strokeStyle = 'rgba(0,0,0,.22)'; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(110, 197); ctx.lineTo(190, 197); ctx.moveTo(110, 202); ctx.lineTo(190, 202); ctx.stroke();

  // Handle: black, bolted to the top chamber on its right.
  ctx.strokeStyle = col.dark ? '#0E0D0C' : '#1F1D1B'; ctx.lineWidth = 11; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  ctx.beginPath(); ctx.moveTo(198, 122); ctx.lineTo(236, 128); ctx.quadraticCurveTo(244, 130, 242, 140); ctx.lineTo(234, 176); ctx.quadraticCurveTo(232, 184, 222, 182); ctx.lineTo(188, 178); ctx.stroke();
  ctx.strokeStyle = 'rgba(255,255,255,.12)'; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(206, 121); ctx.lineTo(234, 126); ctx.stroke();

  // Top chamber: one piece with its pouring spout, flaring to the rim.
  var rY = 106, tB = 192;
  ctx.fillStyle = metalFill(84, 206); ctx.strokeStyle = col.strong; ctx.lineWidth = 2; ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(114, tB); ctx.lineTo(98, rY + 8); ctx.lineTo(80, rY - 4); ctx.quadraticCurveTo(88, rY - 4, 98, rY);
  ctx.lineTo(204, rY); ctx.lineTo(186, tB); ctx.closePath(); ctx.fill(); ctx.stroke();
  facets(102, 204, 114, 186, rY + 2, tB);

  // Looking in through the open top: the dark interior, the column's
  // mouth in the middle, and the coffee's surface climbing towards the rim.
  var oX = 151, oRx = 50, oRy = 13;
  ctx.save(); ctx.beginPath(); ctx.ellipse(oX, rY, oRx, oRy, 0, 0, Math.PI * 2); ctx.clip();
  ctx.fillStyle = col.dark ? '#0B0908' : '#2A2420'; ctx.fillRect(oX - oRx, rY - oRy, oRx * 2, oRy * 2);
  ctx.strokeStyle = metal[3]; ctx.lineWidth = 3; ctx.beginPath(); ctx.ellipse(oX, rY - 1, oRx - 1, oRy - 1, 0, Math.PI, Math.PI * 2); ctx.stroke();
  var depth = (1 - flow) * 22;
  if (flow < 0.95) {        // the column's top, until the coffee covers it
    ctx.fillStyle = metal[1]; ctx.beginPath(); ctx.ellipse(oX, rY + 6 + Math.min(depth, 10) * 0.2, 8, 3, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#120D09'; ctx.beginPath(); ctx.ellipse(oX, rY + 6 + Math.min(depth, 10) * 0.2, 5, 1.8, 0, 0, Math.PI * 2); ctx.fill();
  }
  if (flow > 0.01) {
    var sy = rY + 2 + depth * 0.45;
    var cg = ctx.createRadialGradient(oX, sy, 2, oX, sy, oRx);
    cg.addColorStop(0, gurgle > 0.3 ? '#C9A27A' : '#8A5A36'); cg.addColorStop(1, '#3A2418');
    ctx.fillStyle = cg; ctx.beginPath(); ctx.ellipse(oX, sy, oRx * (0.82 + flow * 0.16), oRy * (0.8 + flow * 0.18), 0, 0, Math.PI * 2); ctx.fill();
    // Fresh coffee welling from the column, ringed with foam.
    if (on && !still) {
      var pulse = 0.6 + 0.4 * Math.sin(tt * (gurgle > 0 ? 14 : 5));
      ctx.fillStyle = 'rgba(201,162,122,' + (0.55 + gurgle * 0.35) + ')';
      ctx.beginPath(); ctx.ellipse(oX, sy, 9 + pulse * 3, 3 + pulse, 0, 0, Math.PI * 2); ctx.fill();
      for (i = 0; i < 7; i++) {
        var ph = ((tt * (1.2 + gurgle * 2) + animRnd(i) * 3) % 1), ang = animRnd(i + 4) * Math.PI * 2;
        ctx.fillStyle = 'rgba(232,210,180,' + 0.6 * (1 - ph) + ')';
        ctx.beginPath(); ctx.arc(oX + Math.cos(ang) * (8 + ph * 26), sy + Math.sin(ang) * (2 + ph * 6), 1 + ph, 0, Math.PI * 2); ctx.fill();
      }
    }
  }
  ctx.restore();
  ctx.strokeStyle = metal[2]; ctx.lineWidth = 2.5; ctx.beginPath(); ctx.ellipse(oX, rY, oRx, oRy, 0, 0, Math.PI * 2); ctx.stroke();
  ctx.strokeStyle = col.strong; ctx.lineWidth = 1; ctx.stroke();

  // Lid: tipped back on its hinge beside the handle, knob on top.
  ctx.save(); ctx.translate(204, rY - 2); ctx.rotate(1.25);
  ctx.fillStyle = metalFill(-110, 0); ctx.strokeStyle = col.strong; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(-108, 0); ctx.lineTo(0, 0); ctx.lineTo(-6, -10); ctx.quadraticCurveTo(-54, -24, -102, -10); ctx.closePath(); ctx.fill(); ctx.stroke();
  ctx.fillStyle = col.dark ? '#0E0D0C' : '#1F1D1B'; ctx.beginPath(); animRoundRect(ctx, -62, -28, 16, 9, 4); ctx.fill();
  ctx.restore();
  ctx.fillStyle = metal[1]; ctx.strokeStyle = col.strong; ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.arc(204, rY - 2, 4, 0, Math.PI * 2); ctx.fill(); ctx.stroke();

  // Steam off the open top once coffee is in.
  if (flow > 0.25) {
    for (var wv = 0; wv < 3; wv++) {
      ctx.strokeStyle = 'rgba(' + col.steam + ',' + 0.2 * Math.min(1, (flow - 0.25) * 2) * (still ? 0.5 : 1) + ')';
      ctx.lineWidth = 2.5; ctx.beginPath();
      for (k = 0; k <= 12; k++) ctx[k ? 'lineTo' : 'moveTo'](128 + wv * 22 + Math.sin(tt * 1.2 + wv * 2 + k * 0.6) * (1.5 + k * 0.45), rY - 8 - k * 2.8);
      ctx.stroke();
    }
  }
}

function drawShotAnim(ctx, tt, M, col, still) {
  var u = tt / M.total * 28, flow = shotProfile(u), vol = animAt(M.cum, M.dt, tt), blond = animEase((u - 23) / 5);
  // Group head and portafilter.
  ctx.fillStyle = col.sunken; ctx.strokeStyle = col.strong; ctx.lineWidth = 2; ctx.lineJoin = 'round';
  ctx.beginPath(); animRoundRect(ctx, 70, 0, 160, 30, 6); ctx.fill(); ctx.stroke();
  ctx.fillStyle = col.card; ctx.beginPath();
  ctx.moveTo(82, 30); ctx.lineTo(218, 30); ctx.lineTo(210, 62); ctx.quadraticCurveTo(208, 70, 200, 70);
  ctx.lineTo(100, 70); ctx.quadraticCurveTo(92, 70, 90, 62); ctx.closePath(); ctx.fill(); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(214, 42); ctx.lineTo(290, 46); ctx.quadraticCurveTo(298, 48, 296, 56); ctx.lineTo(212, 58); ctx.closePath(); ctx.fill(); ctx.stroke();
  ctx.fillStyle = col.wood; ctx.beginPath(); animRoundRect(ctx, 248, 45, 46, 11, 5); ctx.fill();
  ctx.fillStyle = col.sunken;
  [128, 160].forEach(function (sx) { ctx.beginPath(); animRoundRect(ctx, sx, 70, 12, 12, 3); ctx.fill(); ctx.stroke(); });

  var spouts = [134, 166], cupTop = 196, cupBot = 262, cupL = 104, cupR = 196;
  var level = cupBot - 4 - Math.max(0, Math.min(1, vol / (M.yieldG * 1.2))) * (cupBot - cupTop - 14);
  var crema = vol > 1 ? Math.max(4, Math.min(11, 4 + vol / M.yieldG * 9)) : 0;
  var stream = flow > 0.9;
  spouts.forEach(function (sx, si) {
    var dir = si ? -1 : 1;
    if (!stream && flow > 0.05) {
      var period = 1 / (flow * 1.4), ph = ((u + si * 0.37) % period) / period, r = 1.5 + ph * 3;
      ctx.fillStyle = animMix('#4A2B18', '#8A5A36', 0.3); ctx.beginPath();
      if (ph < 0.75) ctx.ellipse(sx, 84 + r, r * 0.9, r, 0, 0, Math.PI * 2);
      else ctx.ellipse(sx, 90 + (ph - 0.75) / 0.25 * (level - 90), 2.6, 3.6, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    if (stream) {
      var w = Math.max(1.4, Math.min(3.4, flow * 1.8)) * (1 - blond * 0.35), top = 84, bot = level - crema * 0.3;
      ctx.strokeStyle = animMix('#4A2B18', '#C9A27A', blond * 0.8); ctx.lineWidth = w; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(sx, top);
      for (var y = top; y <= bot; y += 4) ctx.lineTo(sx + dir * (y - top) * 0.04 + Math.sin(y * 0.15 - tt * 9) * 0.5, y);
      ctx.stroke();
      if (!still && blond < 0.9) {      // tiger striping
        ctx.strokeStyle = 'rgba(217,185,143,' + (0.55 * (1 - blond)) + ')'; ctx.lineWidth = w * 0.7;
        for (var b = 0; b < 8; b++) {
          var yy = top + ((tt * 90 + b * 22) % (bot - top));
          ctx.beginPath(); ctx.moveTo(sx + dir * (yy - top) * 0.04, yy); ctx.lineTo(sx + dir * (yy + 6 - top) * 0.04, Math.min(yy + 6, bot)); ctx.stroke();
        }
      }
    }
  });

  // A glass cup: dark body, crema on top, a speckle of foam.
  function cup() {
    ctx.moveTo(cupL, cupTop); ctx.lineTo(cupR, cupTop); ctx.lineTo(cupR - 4, cupBot - 22); ctx.quadraticCurveTo(cupR - 8, cupBot, 170, cupBot);
    ctx.lineTo(130, cupBot); ctx.quadraticCurveTo(cupL + 8, cupBot, cupL + 4, cupBot - 22); ctx.closePath();
  }
  ctx.save(); ctx.beginPath(); cup(); ctx.clip();
  if (vol > 0.3) {
    var g = ctx.createLinearGradient(0, level, 0, cupBot); g.addColorStop(0, '#3A2418'); g.addColorStop(1, '#1E120B');
    ctx.fillStyle = g; ctx.fillRect(cupL, level, cupR - cupL, cupBot - level);
    var cg = ctx.createLinearGradient(0, level - crema, 0, level + 2);
    cg.addColorStop(0, animMix('#D9B98F', '#E8D2B4', blond)); cg.addColorStop(1, '#9A6B45');
    ctx.fillStyle = cg; ctx.fillRect(cupL, level - crema, cupR - cupL, crema + 2);
    for (var i = 0; i < 40; i++) {
      ctx.fillStyle = 'rgba(122,74,42,' + (0.25 + animRnd(i) * 0.3) + ')'; ctx.beginPath();
      ctx.arc(animLerp(cupL + 3, cupR - 3, animRnd(i + 5)), level - crema + animRnd(i + 50) * crema, 0.6 + animRnd(i + 9) * 1.1, 0, Math.PI * 2); ctx.fill();
    }
    if (stream) spouts.forEach(function (sx) {
      ctx.strokeStyle = 'rgba(232,210,180,.5)'; ctx.lineWidth = 1; ctx.beginPath();
      ctx.ellipse(sx, level - crema + 1, 5 + Math.sin(tt * 8) * 1.5, 1.5, 0, 0, Math.PI * 2); ctx.stroke();
    });
  }
  ctx.restore();
  ctx.strokeStyle = col.glass; ctx.lineWidth = 2; ctx.beginPath(); cup(); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(cupR, 206); ctx.bezierCurveTo(cupR + 22, 206, cupR + 22, 236, cupR - 2, 236); ctx.stroke();
  ctx.fillStyle = 'rgba(255,255,255,.08)'; ctx.fillRect(cupL + 8, cupTop + 6, 5, cupBot - cupTop - 22);
  ctx.strokeStyle = col.strong; ctx.lineCap = 'round'; ctx.beginPath(); ctx.moveTo(78, 276); ctx.lineTo(222, 276); ctx.stroke();
  var sa = Math.max(0, Math.min(1, (vol / M.yieldG - 0.25) * 2)) * (still ? 0.4 : 1);
  if (sa > 0) {
    for (var wv = 0; wv < 2; wv++) {
      ctx.strokeStyle = 'rgba(' + col.steam + ',' + 0.2 * sa + ')'; ctx.lineWidth = 2.5; ctx.beginPath();
      for (var k = 0; k <= 10; k++) ctx[k ? 'lineTo' : 'moveTo'](140 + wv * 22 + Math.sin(tt * 1.1 + wv * 2 + k * 0.6) * (1.5 + k * 0.4), cupTop - 6 - k * 2.4);
      ctx.stroke();
    }
  }
}

function buildTimerEl(r, plan) {
  var me = findIn('method', r.methodId);
  var kind = animKindFor(me, plan);
  var shot = kind === 'shot';
  var rowsHTML = plan.segs.map(function (s, i) {
    return '<li class="timer-step" data-i="' + i + '">' +
      '<span class="ts-t">' + esc(mmss(s.start)) + '</span>' +
      '<span class="ts-l">' + esc(t(s.label)) + '</span>' +
      (s.water ? '<span class="ts-w">+' + s.water + ' g</span>' : '<span class="ts-w"></span>') +
    '</li>';
  }).join('');

  var wrap = document.createElement('div');
  // Fullscreen, not a floating dialog — brewing wants undivided attention,
  // not a card sharing space with the library behind it. See .overlay-full.
  wrap.className = 'overlay overlay-full' + (shot ? ' is-shot' : '') + (plan.segs.length === 1 ? ' is-single' : '');
  wrap.innerHTML =
    '<div class="sheet narrow sheet-timer" role="dialog" aria-modal="true" aria-label="' + esc(titleOf(r)) + '">' +
      '<div class="sheet-head">' +
        '<div class="tm-head">' +
          '<button class="tm-circ glass" data-glass="4" data-action="close-modal" aria-label="' + esc(t('Back')) + '">' + ICON.back + '</button>' +
          '<span class="tm-title"><h2>' + esc(titleOf(r)) + '</h2><span class="timer-eyebrow"></span></span>' +
          '<button class="tm-circ glass timer-mute" data-glass="4" data-action="timer-mute"></button>' +
        '</div>' +
      '</div>' +
      '<div class="sheet-body timer-body">' +
        '<div class="timer-hero">' +
          '<div class="tm-clock' + (plan.water || shot ? ' is-split' : '') + '">' +
            '<span class="tm-time"><span class="timer-elapsed" role="timer" aria-live="off">0:00</span>' +
            '<span class="timer-total">' + esc(t('of')) + ' ' + esc(mmss(plan.total)) + '</span></span>' +
            (plan.water
              ? '<span class="tm-water"><span class="timer-poured">0<small> g</small></span>' +
                  '<span class="timer-total">' + esc(t('of')) + ' ' + plan.water + ' g ' + esc(t('poured')) + '</span></span>'
              : shot && Number(r.dose) > 0
                ? '<span class="tm-water"><span class="timer-poured is-dose">' + num(r.dose) + '<small> g</small></span>' +
                    '<span class="timer-total">' + esc(t('in the basket')) + '</span></span>'
                : '') +
          '</div>' +
          (kind ? animHTML(t({ aero: 'AeroPress brewing into the mug', pour: 'Water in the cone', shot: 'Espresso pouring into the cup',
            immersion: 'Coffee steeping in the press', moka: 'Moka pot brewing on the stove' }[kind])) : '') +
          '<div class="timer-now glass" data-glass="8">' +
            '<span class="tm-done-cup" aria-hidden="true">' + DONE_CUP + '</span>' +
            '<span class="timer-now-kicker"></span>' +
            '<span class="timer-now-label"></span>' +
            '<span class="timer-now-sub"></span>' +
            '<div class="tm-rate rate" role="group" aria-label="' + esc(t('Rate this cup')) + '">' +
              [1, 2, 3, 4, 5].map(function (n) {
                return '<button type="button" data-action="rate-recipe" data-id="' + esc(r.id) + '" data-v="' + n + '" ' +
                  'aria-label="' + esc(t('Rate') + ' ' + n) + '">' + iconBean(false) + '</button>';
              }).join('') +
            '</div>' +
            '<div class="tm-dial">' +
              '<span class="tm-dial-q" id="tmDialQ">' + esc(t('How did it taste?')) + '</span>' +
              '<div class="tm-dial-opts" role="group" aria-labelledby="tmDialQ">' +
                DIAL_TASTES.map(function (x) {
                  return '<button type="button" data-action="dial-taste" data-v="' + x[0] + '" aria-pressed="false">' + esc(t(x[1])) + '</button>';
                }).join('') +
              '</div>' +
              '<div class="tm-dial-tip" role="status" aria-live="polite"></div>' +
            '</div>' +
          '</div>' +
          '<div class="timer-next"><span class="nt"></span><span class="nx"></span></div>' +
          '<p class="sr-only timer-announce" role="status" aria-live="polite"></p>' +
        '</div>' +
        '<div class="timer-list">' +
          '<ol class="timer-steps">' + rowsHTML + '</ol>' +
        '</div>' +
      '</div>' +
      '<div class="sheet-foot timer-foot glass" data-glass="6">' +
        '<button class="timer-side glass" data-glass="4" data-action="timer-reset" aria-label="' + esc(t('Restart')) + '" title="' + esc(t('Restart')) + '">' + ICON.replay + '</button>' +
        '<div class="tm-play">' +
          '<svg class="tm-ring" viewBox="0 0 100 100" aria-hidden="true">' +
            '<circle class="ttrack" cx="50" cy="50" r="' + TM_R + '"></circle>' +
            '<circle class="tprog" cx="50" cy="50" r="' + TM_R + '" transform="rotate(-90 50 50)" ' +
              'stroke-dasharray="0 ' + TM_C.toFixed(2) + '"></circle>' +
          '</svg>' +
          '<button class="timer-toggle glass" data-glass="3" data-action="timer-toggle"></button>' +
        '</div>' +
        (shot
          ? '<button class="timer-side glass" data-glass="4" data-action="timer-skip" aria-label="' + esc(t('Stop the shot')) + '" title="' + esc(t('Stop the shot')) + '">' + ICON.stop + '</button>'
          : '<button class="timer-side glass" data-glass="4" data-action="timer-skip" aria-label="' + esc(t('Skip to next step')) + '" title="' + esc(t('Skip to next step')) + '">' + ICON.skip + '</button>') +
      '</div>' +
    '</div>';
  wrap.addEventListener('mousedown', function (ev) { if (ev.target === wrap) closeModal(); });
  return wrap;
}

function openTimer(id) {
  var r = viewRecipe(recipeById(id));
  if (!r) return;
  var plan = timerPlan(r);
  if (!plan) { toast(t('Add a brew time or pouring steps first.')); return; }

  stopTimer();
  timer = {
    shot: animKindFor(findIn('method', r.methodId), plan) === 'shot',
    anim: (function (kind) {
      return kind === 'aero' ? aeroModel(plan, r.dose, r.water)
        : kind === 'immersion' ? immersionModel(plan, r.dose, r.water)
        : kind === 'moka' ? mokaModel(plan)
        : kind === 'shot' ? shotModel(plan, r.dose)
        : kind === 'pour' ? pourModel(plan, r.dose) : null;
    })(animKindFor(findIn('method', r.methodId), plan)),
    id: id, ratio: (Number(r.dose) > 0 && Number(r.water) > 0) ? ratio(r.dose, r.water) : '',
    plan: plan, el: buildTimerEl(r, plan), sheet: null,
    elapsed: 0, running: false, from: 0, at: 0, raf: 0, seg: -1, wake: null,
    cueSeg: null, warned: false, tick: 0
  };
  timer.sheet = timer.el.querySelector('.sheet-timer');
  // Close and sound float over the page as it scrolls; the title between
  // them steps out of the way once there's content passing under it.
  timer.sheet.addEventListener('scroll', function () {
    timer && timer.sheet.classList.toggle('is-scrolled', timer.sheet.scrollTop > 8);
  }, { passive: true });

  openModal({
    render: function () { return timer.el; },
    onClose: stopTimer,
    // A stray tap outside the sheet or an Escape while the kettle's still
    // going is exactly the moment a silent close costs the most — ask first.
    guardClose: function () {
      if (!timer || !timer.running) return true;
      confirmDanger({
        title: t('Still brewing'),
        body: '<p>' + esc(t('Your timer is running. Leaving now will stop it and you’ll need to start over.')) + '</p>',
        confirmLabel: t('Leave anyway'),
        onConfirm: function () {
          closeModal();       // dismiss this confirmation
          closeModal(true);   // then force-close the timer underneath it
        }
      });
      return false;
    }
  });
  // Opens paused: you press play when the kettle is over the bed, not when
  // the sheet happens to finish animating in.
  timerPaint();
  timerControls();
  glassAll(timer.el);
}

function timerPaint() {
  if (!timer) return;
  var plan = timer.plan, el = timer.el;
  var e = Math.min(Math.max(timer.elapsed, 0), plan.total);
  var frac = e / plan.total;
  var done = e >= plan.total;

  el.querySelector('.tprog').setAttribute('stroke-dasharray',
    (frac * TM_C).toFixed(2) + ' ' + TM_C.toFixed(2));
  el.querySelector('.timer-elapsed').textContent = mmss(Math.floor(e));

  var i = 0, k;
  for (k = 0; k < plan.segs.length; k++) if (e >= plan.segs[k].start) i = k;

  // Per-step readouts refresh every frame; the heavier work below only
  // runs when the step actually changes.
  var seg = plan.segs[i];
  var segLen = seg.end - seg.start;
  var left = mmss(Math.max(0, Math.ceil(seg.end - e)));
  var kick = el.querySelector('.timer-now-kicker');
  // A step with a pour time pours over its first `pour` seconds, then waits
  // for the next step; one without spreads the water across the step.
  var pourFor = seg.pour ? Math.min(seg.pour, segLen) : segLen;
  var pouringNow = !!seg.water && e - seg.start < pourFor;
  if (!done) {
    // Steps that add no water are not pours — a drawdown or a steep says
    // so rather than announcing a pour of nothing.
    if (seg.water && seg.pour) {
      kick.textContent = pouringNow
        ? t('Pouring now') + ' · ' + mmss(Math.max(0, Math.ceil(seg.start + pourFor - e))) + ' ' + t('left')
        : t('Wait') + ' · ' + t('next pour in') + ' ' + left;
    } else {
      kick.textContent = (seg.water ? t('Pouring now') : t('Now')) + ' · ' + left + ' ' + t('left');
    }
    timer.sheet.classList.toggle('is-waiting', !!seg.water && !pouringNow);
  }
  animDraw(e);
  var poured = el.querySelector('.timer-poured:not(.is-dose)');
  if (poured) {
    var pct = pourFor > 0 ? Math.min(1, Math.max(0, (e - seg.start) / pourFor)) : 1;
    var g = seg.from + (seg.upto - seg.from) * pct;
    poured.innerHTML = Math.round(g) + '<small> g</small>';
    timer.sheet.classList.toggle('is-pouring', pouringNow && timer.running && !done);
  }

  if (i === timer.seg) return;
  timer.seg = i;

  el.querySelector('.timer-eyebrow').textContent = timer.shot
    ? nameOf('method', recipeById(timer.id) ? recipeById(timer.id).methodId : '')
    : t('Step') + ' ' + (i + 1) + ' ' + t('of') + ' ' + plan.segs.length;
  var nxt = plan.segs[i + 1];
  el.querySelector('.timer-next .nt').textContent = nxt ? t('Next') + ' · ' + mmss(nxt.start) : t('Last step');
  el.querySelector('.timer-next .nx').textContent = nxt ? t(nxt.label) : '';

  var rows = el.querySelectorAll('.timer-step');
  for (k = 0; k < rows.length; k++) {
    rows[k].classList.toggle('is-now', k === i);
    rows[k].classList.toggle('is-past', k < i);
  }
  el.querySelector('.timer-now-label').textContent = t(seg.label);
  el.querySelector('.timer-now-sub').textContent = seg.water
    ? t('Add') + ' ' + seg.water + ' g' + (seg.pour ? ' ' + t('in') + ' ' + seg.pour + ' s' : '') +
      (seg.from ? ' · ' + t('up to') + ' ' + seg.upto + ' g' : '')
    : '';
  var say = el.querySelector('.timer-announce');
  // Read out with the pour itself, for brewing with both hands busy —
  // in words, since a screen reader stumbles over "50 g · up to 100 g".
  var spoken = seg.water ? [tf('Add {g} grams', { g: seg.water })]
    .concat(seg.pour ? [tf('over {s} seconds', { s: seg.pour })] : [])
    .concat(seg.from ? [tf('up to {g} grams', { g: seg.upto })] : []).join(', ') + '.' : '';
  if (say) say.textContent = t('Step') + ' ' + (i + 1) + ' ' + t('of') + ' ' + plan.segs.length + '. ' + t(seg.label) +
    (spoken ? ' ' + spoken : '');
  if (rows[i] && rows[i].offsetParent) rows[i].scrollIntoView({ block: 'nearest' });

  // Restart the attention pulse from the top on every step change.
  timer.sheet.classList.remove('pulse');
  void timer.sheet.offsetWidth;
  timer.sheet.classList.add('pulse');
}

/* ---- dialling in ----
   After a brew, one question — sour, balanced or bitter — and one change
   to try next. Sour cups are usually under-extracted and bitter ones
   over-extracted, and grind is the change that moves extraction most, so
   that comes first, sized to the grinder's own unit; the second option
   is the one that suits the method (shot time, water temperature, steep
   time). Each answer is kept on the recipe (the last 20), so its page can
   show how the dialling-in has gone. Answering again for the same brew
   corrects that answer rather than adding another. */
var DIAL_TASTES = [['sour', 'Sour'], ['balanced', 'Balanced'], ['bitter', 'Bitter']];
var DIAL_KEEP = 20;

function grindStep(gr, ty) {
  var unit = String((gr && gr.unit) || '').toLowerCase(), shot = ty === 'Espresso';
  if (/click|clique/.test(unit)) return t(shot ? '1–2 clicks' : '2–3 clicks');
  if (/dial|number|n[uú]mero|step|passo|mark|marca|setting/.test(unit)) return t(shot ? 'half a step' : '1 step');
  return t('a little');
}
function dialAdvice(r, taste) {
  if (taste === 'balanced') return { main: t('Dialled in — keep these settings.'), alt: '', why: '' };
  var ty = methodType(findIn('method', r.methodId)), up = taste === 'sour';
  var alt = ty === 'Espresso' ? (up ? 'Or let the shot run 2–3 s longer.' : 'Or stop the shot 2–3 s earlier.')
    : ty === 'Immersion' || ty === 'AeroPress' || ty === 'Cold brew' ? (up ? 'Or steep 30 s longer.' : 'Or steep 30 s less.')
    : ty === 'Moka pot' ? (up ? 'Or start with hotter water in the base.' : 'Or take it off the heat sooner.')
    : (up ? 'Or brew 1–2 °C hotter.' : 'Or brew 1–2 °C cooler.');
  return {
    main: tf(up ? 'Grind {step} finer next time.' : 'Grind {step} coarser next time.', { step: grindStep(findIn('grinder', r.grinderId), ty) }),
    alt: t(alt),
    why: t(up ? 'Sour usually means the water pulled too little from the coffee.' : 'Bitter usually means it pulled too much.')
  };
}
function dialAdviceHTML(r, taste) {
  var a = dialAdvice(r, taste);
  return '<p class="dial-main">' + esc(a.main) + '</p>' +
    (r.grindSize && taste !== 'balanced' ? '<p class="dial-now">' + esc(tf('Now: {grind}', { grind: r.grindSize })) + '</p>' : '') +
    (a.alt ? '<p class="dial-alt">' + esc(a.alt) + '</p>' : '') +
    (a.why ? '<p class="dial-why">' + esc(a.why) + '</p>' : '');
}
function recordTaste(r, taste) {
  var log = Array.isArray(r.dialIn) ? r.dialIn.slice() : [];
  var entry = { at: Date.now(), taste: taste, grind: r.grindSize || '', dose: r.dose, water: r.water, temp: r.temp, time: r.brewTime || '' };
  var same = timer && timer.dialAt ? log.filter(function (e) { return e.at === timer.dialAt; })[0] : null;
  if (same) { same.taste = taste; }
  else { log.push(entry); if (timer) timer.dialAt = entry.at; }
  r.dialIn = log.slice(-DIAL_KEEP);
  save();
}
function timerDialPaint() {
  if (!timer) return;
  var r = recipeById(timer.id);
  var mine = r && timer.dialAt && (r.dialIn || []).filter(function (e) { return e.at === timer.dialAt; })[0];
  var taste = mine ? mine.taste : '';
  [].forEach.call(timer.el.querySelectorAll('.tm-dial-opts button'), function (b) {
    var on = b.getAttribute('data-v') === taste;
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
  var tip = timer.el.querySelector('.tm-dial-tip');
  if (tip) tip.innerHTML = taste && r ? dialAdviceHTML(r, taste) : '';
  // The advice lands low on the card, under the floating Brew again
  // button; bring it up into view once there is something to read.
  if (tip && taste && tip.lastElementChild) {
    tip.lastElementChild.scrollIntoView({ block: 'nearest', behavior: reduceMotion.matches ? 'auto' : 'smooth' });
  }
}

// The recipe page's record of it: the last cup's advice, then the latest few.
function dialInHTML(r) {
  var log = Array.isArray(r.dialIn) ? r.dialIn : [];
  if (!log.length) return '';
  var last = log[log.length - 1];
  var label = function (k) { return t((DIAL_TASTES.filter(function (x) { return x[0] === k; })[0] || ['', ''])[1]); };
  return '<h2 class="rd-h2">' + esc(t('Dialling in')) + '</h2>' +
    '<div class="rd-dial">' +
      '<div class="rd-dial-last"><span class="k">' + esc(t('Last cup')) + ' · ' + esc(label(last.taste)) + ' · ' + esc(agoLabel(last.at)) + '</span>' +
        dialAdviceHTML(r, last.taste) + '</div>' +
      (log.length > 1 ? '<ol class="rd-dial-log">' + log.slice(-6).reverse().map(function (e) {
        return '<li><span class="rd-dial-t is-' + esc(e.taste) + '">' + esc(label(e.taste)) + '</span>' +
          '<span class="rd-dial-g">' + esc(e.grind || '—') + '</span>' +
          '<time>' + esc(new Date(e.at).toLocaleDateString(locale(), { day: 'numeric', month: 'short' })) + '</time></li>';
      }).join('') + '</ol>' : '') +
    '</div>';
}

/* The brewer leaving at the end of a brew, and coming back for the next.
   Leaving, it shrinks and fades while its height closes up, so the cup
   card glides into its place instead of jumping; the card's own pieces
   then rise in (CSS, keyed off .is-done). .is-leaving holds the brewer on
   screen for the length of its exit, past the rule that hides it. */
function timerAnimOut() {
  var a = timer && timer.el.querySelector('.tm-anim');
  if (!a || reduceMotion.matches || !a.animate || !a.offsetHeight) return;
  var cs = getComputedStyle(a);
  a.classList.add('is-leaving');
  a.animate([
    { height: a.offsetHeight + 'px', marginTop: cs.marginTop, opacity: 1, transform: 'scale(1)' },
    { opacity: 0, transform: 'scale(.86)', offset: 0.55 },
    { height: '0px', marginTop: '0px', opacity: 0, transform: 'scale(.86)' }
  ], { duration: 520, easing: 'cubic-bezier(.3,.7,.25,1)' }).onfinish = done;
  // Hidden pages (a locked phone) pause animations, and with them the
  // finish event: let go of the brewer on time either way.
  var timer2 = setTimeout(done, 650);
  function done() { clearTimeout(timer2); a.classList.remove('is-leaving'); }
}
function timerAnimIn() {
  var a = timer && timer.el.querySelector('.tm-anim');
  if (!a || reduceMotion.matches || !a.animate) return;
  a.animate([{ opacity: 0, transform: 'scale(.92)' }, { opacity: 1, transform: 'scale(1)' }],
    { duration: 380, easing: 'cubic-bezier(.3,.7,.25,1)' });
}

// Shows the recipe's cup score on the beans of the finished brew.
function timerRatePaint() {
  if (!timer) return;
  var r = recipeById(timer.id);
  var n = (r && r.rating) || 0;
  var btns = timer.el.querySelectorAll('.tm-rate button');
  for (var i = 0; i < btns.length; i++) {
    var on = i < n;
    btns[i].classList.toggle('on', on);
    btns[i].innerHTML = iconBean(on);
  }
}

// The ring has closed: say so in the pour card and offer to go again.
function timerFinish() {
  if (!timer) return;
  timerRun(false);
  timerAnimOut();
  timer.sheet.classList.add('is-done');
  var plan = timer.plan;
  timer.el.querySelector('.timer-now-kicker').textContent = t('Done');
  timer.el.querySelector('.timer-now-label').textContent = t('Enjoy your cup');
  timer.el.querySelector('.timer-now-sub').textContent = [mmss(plan.total),
    plan.water ? plan.water + ' g' : '', timer.ratio || ''].filter(Boolean).join(' · ');
  timer.sheet.classList.remove('is-pouring');
  timerRatePaint();
  timerDialPaint();
  var say = timer.el.querySelector('.timer-announce');
  if (say) say.textContent = t('Brew complete.');
  timerControls();
}

/* One tick of the brew: advance the clock, fire any cue this moment has
   earned, repaint. Driven from two places on purpose — see timerRun. */
function timerTick() {
  if (!timer || !timer.running) return;
  timer.elapsed = timer.from + (performance.now() - timer.at) / 1000;
  if (timer.elapsed >= timer.plan.total) {
    timer.elapsed = timer.plan.total;
    timerPaint();
    timerFinish();
    timerCue('done');
    return;
  }
  timerRunCues();
  timerPaint();
}

// The smooth half: repaints at display rate, and stops dead when the page is
// hidden — which is fine, because nothing is visible to paint.
function timerFrame() {
  if (!timer || !timer.running) return;
  timerTick();
  if (timer && timer.running) timer.raf = requestAnimationFrame(timerFrame);
}

function timerRun(on) {
  if (!timer) return;
  timer.running = on;
  if (on) {
    timer.from = timer.elapsed;
    timer.at = performance.now();
    // Pressing play is the gesture browsers require before audio may start.
    timerAudio();
    timer.raf = requestAnimationFrame(timerFrame);
    /* The reliable half. requestAnimationFrame is suspended entirely while
       the page is hidden — a dimmed screen, a lock, another tab — so a
       timer driven by it alone stops counting and silently skips every cue
       the moment you put the phone down, which is precisely when you were
       relying on being told. An interval keeps ticking (throttled, but a
       brew cue does not need sub-second precision), and elapsed time is
       read from the wall clock either way, so the two can never disagree. */
    clearInterval(timer.tick);
    timer.tick = setInterval(timerTick, 250);
    timerWake(true);
  } else {
    cancelAnimationFrame(timer.raf);
    clearInterval(timer.tick);
    timer.tick = 0;
    timerWake(false);
  }
  timerControls();
}

function timerControls() {
  if (!timer) return;
  var done = timer.elapsed >= timer.plan.total;
  var btn = timer.el.querySelector('.timer-toggle');
  // v3's label ladder: Start brewing → Pause → Resume → Brew again. The
  // button is an icon now, so the ladder is its accessible name.
  var label = done ? t('Brew again')
    : timer.running ? t('Pause')
    : timer.elapsed > 0 ? t('Resume') : t('Start brewing');
  btn.innerHTML = done ? ICON.replay : timer.running ? TM_PAUSE : ICON.play;
  btn.setAttribute('aria-label', label);
  btn.setAttribute('title', label);

  var mute = timer.el.querySelector('.timer-mute');
  if (mute) {
    mute.innerHTML = timerMuted ? ICON.soundOff : ICON.soundOn;
    mute.setAttribute('aria-pressed', timerMuted ? 'true' : 'false');
    var ml = t(timerMuted ? 'Unmute step cues' : 'Mute step cues');
    mute.setAttribute('aria-label', ml);
    mute.setAttribute('title', ml);
    mute.classList.toggle('is-muted', timerMuted);
  }

  timer.sheet.classList.toggle('is-running', timer.running);
}

// Rewinds in place: a running timer keeps running from zero, a paused one
// stays paused at zero. Only "Brew again" (a finished ring) starts itself.
function timerReset(andRun) {
  if (!timer) return;
  var resume = andRun || timer.running;
  timerRun(false);
  timer.elapsed = 0;
  timer.seg = -1;
  timer.cueSeg = null;
  timer.warned = false;
  timer.dialAt = null;               // a new brew gets its own answer
  var wasDone = timer.sheet.classList.contains('is-done');
  timer.sheet.classList.remove('is-done');
  if (wasDone) timerAnimIn();
  timerPaint();
  if (resume) timerRun(true); else timerControls();
}

function stopTimer() {
  if (!timer) return;
  cancelAnimationFrame(timer.raf);
  clearInterval(timer.tick);
  timerWake(false);
  timer = null;
}

// Brewing means watching the screen without touching it, which is exactly
// when the phone decides to sleep. Best-effort only — unsupported browsers
// and rejected requests just carry on without it.
function timerWake(on) {
  if (!timer || !navigator.wakeLock) return;
  if (on) {
    if (timer.wake) return;
    navigator.wakeLock.request('screen').then(function (lock) {
      if (timer && timer.running) timer.wake = lock;
      else lock.release().catch(function () {});
    }, function () {});
  } else if (timer.wake) {
    timer.wake.release().catch(function () {});
    timer.wake = null;
  }
}

/* ---------------------------------------------------------
   8. Modal stack
   --------------------------------------------------------- */

var modalRoot = document.getElementById('modalRoot');
var stack = [];

function openModal(m) {
  var top = stack[stack.length - 1];
  if (top && top.capture) top.capture();
  stack.push(m);
  renderModals();
}
// `force` bypasses a modal's own guardClose — used once a guarded modal's
// own confirmation has already been answered, so it doesn't ask twice.
function closeModal(force) {
  var top = stack[stack.length - 1];
  if (!force && top && top.guardClose && !top.guardClose()) return;
  var m = stack.pop();
  if (m && m.onClose) m.onClose();
  renderModals();
}
/* Back closes a page instead of leaving the app.

   One history entry is kept per open page, and the two are reconciled here
   rather than in closeModal, because not every path goes through it —
   saveEntity pops the stack itself so the callback can write into the
   parent's draft before anything repaints. renderModals is the one place
   they all meet.

   Unwinding only touches entries still known to be ours. Saving a recipe
   from another recipe's page changes the hash right after closing, which
   puts an entry on top that is not a page; stepping back over it would
   undo that navigation instead of tidying up. */
var historyDepth = 0;
var ignorePops = 0;
var inPopstate = false;

function syncHistory() {
  var want = stack.length;
  while (historyDepth < want) {
    historyDepth++;
    history.pushState({ brewDepth: historyDepth }, '');
  }
  if (want < historyDepth) {
    var extra = historyDepth - want;
    historyDepth = want;
    if (!history.state || !history.state.brewDepth) return;   // not ours to unwind
    ignorePops++;
    // Deferred, and re-checked when it runs. Saving a recipe closes the page
    // and *then* changes the hash to the recipe just saved; unwinding
    // regardless would undo that and drop the reader back on the old one.
    setTimeout(function () {
      if (!history.state || !history.state.brewDepth) { ignorePops--; return; }
      history.go(-extra);
    }, 0);
  }
}

window.addEventListener('popstate', function (ev) {
  if (ignorePops > 0) { ignorePops--; return; }
  var want = (ev.state && ev.state.brewDepth) || 0;
  historyDepth = want;
  inPopstate = true;
  while (stack.length > want) {
    var before = stack.length;
    closeModal();
    // Not just "unchanged": a running timer answers a close by opening a
    // confirmation, so the stack grows. Either way nothing was dismissed,
    // so stop and restore an entry for whatever is still open.
    if (stack.length >= before) {
      inPopstate = false;
      syncHistory();
      return;
    }
  }
  inPopstate = false;
  // Landing on an entry that outlived its page — left behind when a save
  // navigated away — would otherwise leave the count too high, and the next
  // page would open without an entry of its own for Back to consume.
  historyDepth = stack.length;
});

/* Form pages move like pages, not sheets: a new one slides in from the
   right while what it covers eases left and dims, and a closing one slides
   back out the same way — the push and pop a recipe gets. The page
   underneath stays shown until the new one has fully covered it. */
var shownStackLen = 0;
var PAGE_SLIDE = { duration: 380, easing: 'cubic-bezier(.22,.8,.24,1)' };
function slidePages(prevLen, leaving) {
  if (reduceMotion.matches || !modalRoot.animate) return;
  var top = stack[stack.length - 1];
  var topPage = top && top.el && top.el.classList.contains('page') ? top.el : null;
  var under = function (i) {
    for (var j = i; j >= 0; j--) if (stack[j].el && stack[j].el.classList.contains('page')) return stack[j].el;
    return view;
  };
  if (stack.length > prevLen && topPage) {
    var below = under(stack.length - 2);
    below.classList.remove('is-behind');
    topPage.animate([{ transform: 'translateX(100%)' }, { transform: 'none' }], PAGE_SLIDE);
    var a = below.animate([{ transform: 'none', opacity: 1 }, { transform: 'translateX(-28%)', opacity: .55 }], PAGE_SLIDE);
    a.onfinish = function () { if (below !== view && below.isConnected && topPage.isConnected) below.classList.add('is-behind'); };
  } else if (leaving) {
    // Outside modalRoot, so a repaint of the stack mid-slide can't drop it.
    leaving.setAttribute('inert', '');
    document.body.appendChild(leaving);
    var back = under(stack.length - 1);
    back.animate([{ transform: 'translateX(-28%)', opacity: .55 }, { transform: 'none', opacity: 1 }], PAGE_SLIDE);
    var out = leaving.animate([{ transform: 'none' }, { transform: 'translateX(100%)' }], PAGE_SLIDE);
    out.onfinish = out.oncancel = function () { leaving.remove(); };
    setTimeout(function () { if (leaving.isConnected) leaving.remove(); }, PAGE_SLIDE.duration + 120);
  }
}

function renderModals() {
  // Every re-render throws the sheets away and builds fresh ones, which resets
  // their scroll to the top. Adding or removing a step near the bottom of a
  // long form would otherwise fling you back to the first field, so carry each
  // sheet's scroll position across the rebuild.
  var scrolls = stack.map(function (m) {
    var body = m.el && m.el.querySelector('.sheet-body');
    return body ? body.scrollTop : 0;
  });
  // A page that just closed is kept for its slide out (see slidePages).
  var prevLen = shownStackLen, gone = modalRoot.lastElementChild;
  var leaving = stack.length < prevLen && gone && gone.classList.contains('page') ? gone : null;
  shownStackLen = stack.length;

  modalRoot.innerHTML = '';
  // Titles gather as the stack renders, so each page's breadcrumb can name
  // the pages that led to it.
  var trail = baseCrumbs();
  stack.forEach(function (m, i) {
    var el = m.render();
    m.el = el;
    modalRoot.appendChild(el);
    var body = el.querySelector('.sheet-body');
    if (body && scrolls[i]) body.scrollTop = scrolls[i];
    // A form's title steps aside once the form scrolls under it; Close stays.
    if (body && el.classList.contains('page')) {
      var syncScrolled = (function (page, b) {
        return function () { page.classList.toggle('is-scrolled', b.scrollTop > 8); };
      })(el, body);
      body.addEventListener('scroll', syncScrolled, { passive: true });
      syncScrolled();
    }

    var crumbs = el.querySelector('.crumbs');
    var heading = el.querySelector('.page-head h2');
    if (crumbs) crumbs.innerHTML = crumbTrail(trail, i);
    if (heading) trail.push({ label: heading.textContent, depth: i });
    glassAll(el);

  });

  /* A page is hidden only when another page covers it. Anything that still
     floats — a confirmation, the timer — is meant to sit *over* the page
     that opened it, and hiding that page would drop the reader back to the
     recipe list behind. The pages themselves stay in the DOM regardless: a
     form's element is where its typed values are read back from. */
  var pages = stack.map(function (m) {
    return m.el && m.el.classList.contains('page') ? m.el : null;
  });
  pages.forEach(function (el, i) {
    if (!el) return;
    var coveredByPage = false;
    for (var j = i + 1; j < pages.length; j++) if (pages[j]) coveredByPage = true;
    el.classList.toggle('is-behind', coveredByPage);
  });
  slidePages(prevLen, leaving);

  document.body.style.overflow = stack.length ? 'hidden' : '';
  /* The page covers the app, so the app must leave the tab order with it.
     Without this, tabbing past a form's last field walks into the hundred
     recipe links still rendered underneath. inert also takes them out of
     the accessibility tree; the attribute is ignored where unsupported, so
     aria-hidden carries those cases. */
  var covered = stack.some(function (m) {
    return m.el && m.el.classList && m.el.classList.contains('page');
  });
  [view, document.querySelector('.foot'), document.querySelector('.topbar')].forEach(function (el) {
    if (!el) return;
    if (covered) { el.setAttribute('inert', ''); el.setAttribute('aria-hidden', 'true'); }
    else { el.removeAttribute('inert'); el.removeAttribute('aria-hidden'); }
  });
  var last = stack[stack.length - 1];
  // Only on the way in. Re-focusing the first field on every re-render is the
  // other half of the same jump — the browser scrolls whatever it focuses into
  // view, so editing a step at the bottom would drag the form back to the top.
  if (last && last.el && !last.focused) {
    last.focused = true;
    // Confirmation dialogs have no field to land on — fall back to Cancel,
    // the safe default action, so a keyboard user can hit Enter to back
    // out immediately instead of landing nowhere.
    var focusable = last.el.querySelector('input,select,textarea,.dialog .btn-ghost');
    // Not when the first field is a dropdown: focusing one opens its list,
    // and a form that arrives with Coffee already open reads as a misclick.
    if (focusable && focusable.closest('.combo')) focusable = null;
    if (focusable && !('ontouchstart' in window)) focusable.focus();
  }

  // Not while unwinding: the browser has already moved, and matching it
  // again would step back twice for one press.
  if (!inPopstate) syncHistory();
}

/* On a phone a list squeezed under a field halfway down the screen shows
   three options. Scroll the field's label up to just under the floating
   head instead, so the list gets the rest of the screen. The last fields
   can't scroll that far on their own, so the body borrows room at its
   foot. When the list closes — a pick, or a tap elsewhere — dropLift()
   takes the page back to where it was and hands that room back. Returns
   the height left under the field once it has arrived.

   Where the page started is kept on the open page (the modal), not on
   the scrolling element: the Filters page is rebuilt on every keystroke,
   and its scroller with it. Moving straight from one dropdown to another
   keeps the first starting point. */
function liftHost() { return stack[stack.length - 1] || liftHost.page; }
liftHost.page = {};
function liftField(scroller, box, field, list) {
  var host = liftHost();
  if (!host._lift) host._lift = { from: scroller.scrollTop };
  clearTimeout(host._lift.timer);
  var label = box.querySelector('label') || field;
  var sb = scroller.getBoundingClientRect();
  var head = parseFloat(getComputedStyle(scroller).scrollPaddingTop) || 8;
  var by = label.getBoundingClientRect().top - sb.top - head;
  // An open list counts towards the scrollable length even though it is
  // positioned over the page, so it's left out while the room is measured:
  // otherwise the room vanishes once the list is cut to fit, and the field
  // stops short of the top.
  if (list) list.style.display = 'none';
  var room = scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop;
  if (list) list.style.display = '';
  if (by > room) {
    if (!scroller.dataset.basePad) scroller.dataset.basePad = getComputedStyle(scroller).paddingBottom;
    var extra = (+scroller.dataset.extraPad || 0) + Math.ceil(by - room);
    scroller.dataset.extraPad = extra;
    scroller.style.paddingBottom = 'calc(' + scroller.dataset.basePad + ' + ' + extra + 'px)';
  }
  // Down to the floating Cancel / Save bar, not under it.
  var host = scroller.parentNode, foot = null;
  while (host && host !== document.body && !(foot = host.querySelector('.sheet-foot'))) host = host.parentNode;
  var floor = foot ? Math.min(sb.bottom, foot.getBoundingClientRect().top) : sb.bottom;
  // Where the field will end up: measured before scrolling, and moved by
  // as far as the page can actually go — a smooth scroll hasn't started
  // yet when this returns, an instant one already has.
  var fieldBottom = field.getBoundingClientRect().bottom;
  var maxTop = scroller.scrollHeight - scroller.clientHeight;
  var moved = Math.min(scroller.scrollTop + by, maxTop) - scroller.scrollTop;
  if (Math.abs(by) >= 2) {
    scroller.scrollTo({ top: scroller.scrollTop + by, behavior: reduceMotion.matches ? 'auto' : 'smooth' });
  }
  return floor - (fieldBottom - moved) - 12;
}
function dropLift() {
  var host = liftHost(), st = host._lift;
  if (!st) return;
  var root = host.el || document;
  var scroller = root.querySelector('.sheet-body');
  if (!scroller) { host._lift = null; return; }
  var smooth = !reduceMotion.matches;
  scroller.scrollTo({ top: st.from, behavior: smooth ? 'smooth' : 'auto' });
  // The borrowed room goes once the page is back, not before: taking it
  // away mid-scroll would snap the page up to the new bottom.
  clearTimeout(st.timer);
  st.timer = setTimeout(function () {
    if (host._lift !== st) return;
    host._lift = null;
    var sc = root.querySelector('.sheet-body');
    if (!sc) return;
    sc.style.paddingBottom = '';
    delete sc.dataset.basePad;
    delete sc.dataset.extraPad;
  }, smooth ? 450 : 0);
}

// A text field with suggestions (Roaster in the coffee form) gets the same
// lift, so the browser's suggestion list has room to open under it.
document.addEventListener('focusin', function (ev) {
  var el = ev.target;
  if (!phoneWidth.matches || el.tagName !== 'INPUT' || !el.getAttribute('list')) return;
  var scroller = el.closest('.sheet-body');
  if (scroller) liftField(scroller, el.closest('.field') || el, el);
});
document.addEventListener('focusout', function (ev) {
  var el = ev.target;
  if (!phoneWidth.matches || el.tagName !== 'INPUT' || !el.getAttribute('list')) return;
  dropLift();
});

// You pressed "Add step" because you have a step to write — put the cursor in
// it. Scrolls the fresh row into view too, which is the one case where moving
// the view is what you actually asked for.
function focusLastStep(m, rowSelector) {
  if (!m.el) return;
  var rows = m.el.querySelectorAll(rowSelector);
  if (!rows.length) return;
  var row = rows[rows.length - 1], input = row.querySelector('input');
  if (!input) return;
  input.focus({ preventScroll: true });
  revealAboveBars(row, stepToolsFor(row));
}

// The Add step button under a step list, when the row is that list's last:
// writing the last step, the next one is the likely thing to add.
function stepToolsFor(row) {
  var list = row && row.parentNode;
  if (!list || row !== list.lastElementChild) return null;
  var tools = list.parentNode && list.parentNode.querySelector('.steps-tools');
  return tools || null;
}
// Tapping into a step on a phone keeps it — and, on the last step, the
// Add step button under it — above the keyboard and the floating bar.
document.addEventListener('focusin', function (ev) {
  if (!phoneWidth.matches) return;
  var row = ev.target.closest && ev.target.closest('.stepbuild-row');
  if (row) revealAboveBars(row, stepToolsFor(row));
});

/* Brings an element (and, room allowing, `also` below it) into view
   above whatever covers the bottom of the screen: the floating Cancel /
   Save bar and, on a phone, the keyboard.
   The keyboard only finishes opening a moment after the focus that
   summons it — and the bar rides up with it — so this measures again once
   the visible area has stopped changing. */
function revealAboveBars(el, also) {
  var scroller = el.closest('.sheet-body');
  if (!scroller) return;
  var vv = window.visualViewport;
  function run() {
    if (!el.isConnected) return;
    var r = el.getBoundingClientRect();
    var bottom = vv ? vv.offsetTop + vv.height : window.innerHeight;
    var host = scroller.parentNode, foot = null;
    while (host && host !== document.body && !(foot = host.querySelector('.sheet-foot'))) host = host.parentNode;
    if (foot) bottom = Math.min(bottom, foot.getBoundingClientRect().top);
    var top = scroller.getBoundingClientRect().top + (parseFloat(getComputedStyle(scroller).scrollPaddingTop) || 0);
    // Bring `also` (the Add step button) into view as well — but only if
    // both fit; el itself never leaves the screen for it.
    var end = r.bottom;
    if (also && also.isConnected) {
      var a = also.getBoundingClientRect();
      if (a.bottom - r.top <= bottom - 12 - top) end = Math.max(end, a.bottom);
    }
    var by = end - (bottom - 12);
    if (by <= 0) { if (r.top < top) by = r.top - top; else return; }
    scroller.scrollBy({ top: by, behavior: reduceMotion.matches ? 'auto' : 'smooth' });
  }
  run();
  if (!vv) return;
  var settle = 0;
  function onResize() {
    clearTimeout(settle);
    settle = setTimeout(run, 60);
  }
  vv.addEventListener('resize', onResize);
  setTimeout(function () { vv.removeEventListener('resize', onResize); }, 1200);
}

/* Forms are pages, not sheets. They are long, they nest — a recipe can
   open a coffee, which can open a roaster — and on a phone a stack of
   sheets over a dimmed list gives no sense of where you are. A page with a
   breadcrumb does, and the trail is just the modal stack drawn out.

   The head rides at the top of the scrolling body and the foot floats at
   the bottom, so Close and Save are always reachable — Save above the
   keyboard too. Once the form scrolls, the trail and title fade and the
   form passes under a lone glass Close, the way the timer's controls
   float. Class names from the sheet era are kept where behaviour hangs
   off them (.sheet-body carries scroll position across re-renders).

   Confirmations are deliberately not pages: v3 reserves the centred modal
   for destructive choices, and an interruption should read as one. */
function sheet(opts) {
  var wrap = document.createElement('div');
  wrap.className = 'page';
  wrap.innerHTML =
    '<div class="page-inner' + (opts.narrow ? ' narrow' : '') + '" role="dialog" aria-modal="true">' +
      '<div class="sheet-body">' +
        '<div class="page-head">' +
          '<nav class="crumbs" aria-label="' + esc(t('Breadcrumb')) + '"></nav>' +
          '<div class="page-title-row">' +
            '<h2>' + esc(opts.title) + '</h2>' +
            '<button class="iconbtn glass" data-glass="4" data-action="close-modal" aria-label="' + esc(t('Close')) + '">' + ICON.close + '</button>' +
          '</div>' +
        '</div>' +
        opts.body +
      '</div>' +
      '<div class="sheet-foot glass" data-glass="6">' + opts.foot + '</div>' +
    '</div>';
  return wrap;
}

/* Renders the trail leading to the page at `depth`, every step of it
   clickable: a crumb pointing into the app closes the whole stack and goes
   there, one pointing at an earlier page closes back down to it. */
function crumbTrail(trail, depth) {
  return trail.map(function (c) {
    if (c.hash !== undefined) {
      return '<a href="' + esc(c.hash) + '" data-action="crumb-home" data-hash="' + esc(c.hash) + '">' +
        esc(c.label) + '</a>';
    }
    return '<button data-action="crumb-back" data-depth="' + c.depth + '">' + esc(c.label) + '</button>';
  }).join('<span class="crumb-sep" aria-hidden="true">/</span>') +
    (trail.length ? '<span class="crumb-sep" aria-hidden="true">/</span>' : '');
}

/* Where the trail starts: the recipe list, plus the recipe being looked at
   if the form was opened from one. Everything after this comes from the
   stack itself. */
function baseCrumbs() {
  if ((location.hash || '') === '#/library') {
    return [{ label: t('Library'), hash: '#/library' }];
  }
  if ((location.hash || '') === '#/account') {
    return [{ label: t('Account'), hash: '#/account' }];
  }
  var out = [{ label: t('Recipes'), hash: '#/' }];
  var m = (location.hash || '').match(/^#\/r\/(.+)$/);
  if (m) {
    var r = recipeById(decodeURIComponent(m[1]));
    if (r) out.push({ label: titleOf(r), hash: location.hash });
  }
  return out;
}

// A themed stand-in for the browser's own confirm() — used for anything
// that destroys data, so the moment users are most at risk of a mis-click
// never drops out of the app's own design language into an OS dialog.
// `body` is HTML (already escaped by the caller where it embeds user text).
//
// Deliberately its own centered dialog, not sheet() — v3 treats these as
// two different components: BottomSheet (forms, rises from the bottom
// edge) vs. Modal (centered, "reserved for confirmations and destructive
// choices"). Reusing sheet() here would dock every delete/reset prompt to
// the bottom edge on mobile along with ordinary forms, when the whole
// point of a centered dialog is that it reads as a deliberate interrupt
// rather than routine navigation.
function confirmDanger(opts) {
  var m = {
    _onConfirm: opts.onConfirm,
    render: function () {
      var wrap = document.createElement('div');
      wrap.className = 'overlay overlay-modal';
      wrap.innerHTML =
        '<div class="dialog" role="alertdialog" aria-modal="true" aria-label="' + esc(opts.title) + '">' +
          '<h2>' + esc(opts.title) + '</h2>' +
          '<div class="dialog-body">' + opts.body + '</div>' +
          '<div class="dialog-foot">' +
            '<button class="btn btn-ghost" data-action="close-modal">' + esc(t('Cancel')) + '</button>' +
            '<button class="btn btn-danger" data-action="confirm-danger">' + esc(opts.confirmLabel) + '</button>' +
          '</div>' +
        '</div>';
      wrap.addEventListener('mousedown', function (ev) { if (ev.target === wrap) closeModal(); });
      return wrap;
    }
  };
  openModal(m);
}

/* ---------------------------------------------------------
   9. Recipe form
   --------------------------------------------------------- */

function blankRecipe() {
  return {
    // Nothing is pre-filled: every field opens empty and leans on its
    // placeholder for the hint. A silently pre-selected grinder or a 94 already
    // sitting in the temperature box is a value the user never chose but that
    // gets saved as though they did — placeholders suggest without asserting.
    id: '', name: '', coffeeId: '',
    grinderId: '', grindSize: '',
    methodId: '',
    styleId: '',
    dose: '', water: '', temp: '', brewTime: '',
    steps: [{ t: '', label: '', water: '' }],
    notes: '', rating: 0, fav: false
  };
}

/* ---- searchable selects ----
   The recipe form's pickers outgrew a native <select>: fifty-eight coffees
   is a list you search, not one you scroll. Each select stays in the DOM,
   hidden, as the single source of truth — readRecipeForm reads it, and the
   steps preview hangs off its change events. The
   field on top only ever writes into it and fires change, so none of that
   logic has to know it exists.

   Styled with Cupform v3.1's Combobox classes, so these read as the same
   control as the filters page, minus the "on" fill: a chosen value in a
   form is an answer, not an active filter. */

// Accents are ignored so "familia" finds "Família" and "epoca" finds
// "Época" — typing them on a phone keyboard is the slow way round.
function fold(str) {
  return String(str || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

/* select[data-search] becomes the app's dropdown with typing to search;
   select[data-pick] the same dropdown without it, for a short fixed list
   such as Sort, where there is nothing worth searching. */
function enhanceSelects(root) {
  [].forEach.call(root.querySelectorAll('select[data-search]:not([data-enhanced]), select[data-pick]:not([data-enhanced])'), enhanceSelect);
}

function enhanceSelect(sel) {
  sel.setAttribute('data-enhanced', '');
  sel.hidden = true;
  var pickOnly = sel.hasAttribute('data-pick');

  var listId = sel.id + '-list';
  var wrap = document.createElement('div');
  wrap.className = 'combo combo-form';
  wrap.innerHTML =
    '<div class="combo-field">' +
      '<input class="combo-input" id="' + sel.id + '-q" type="text" role="combobox" autocomplete="off" ' +
        'aria-autocomplete="list" aria-expanded="false" aria-controls="' + listId + '" />' +
      '<button type="button" class="combo-clear" tabindex="-1" aria-label="' + esc(t('Clear')) + '" hidden>' + ICON.close + '</button>' +
      '<button type="button" class="combo-toggle" tabindex="-1" aria-label="' + esc(t('Show options')) + '">' + ICON.chevDown + '</button>' +
    '</div>' +
    '<div class="combo-list" id="' + listId + '" role="listbox" hidden></div>';
  sel.parentNode.insertBefore(wrap, sel);

  // The field's own label points at the hidden select; move it to the
  // input so tapping the label still lands somewhere.
  var lbl = sel.closest('.field') && sel.closest('.field').querySelector('label[for="' + sel.id + '"]');
  if (lbl) lbl.setAttribute('for', sel.id + '-q');

  var field = wrap.querySelector('.combo-field');
  var input = wrap.querySelector('.combo-input');
  var list = wrap.querySelector('.combo-list');
  var clear = wrap.querySelector('.combo-clear');
  var active = -1, shown = [];

  function options() {
    return [].filter.call(sel.options, function (o) { return o.value; });
  }
  function placeholder() {
    var none = [].filter.call(sel.options, function (o) { return !o.value; })[0];
    return none ? none.text : '';
  }
  // The chosen value carries its secondary text too: two coffees can share a
  // name ("Gabriel Lamounier" from Sabino and from Williams & Sons), and the
  // field has to say which one it holds, not just the list.
  function current() {
    if (!(sel.selectedIndex >= 0 && sel.value)) return '';
    var o = sel.options[sel.selectedIndex], meta = o.getAttribute('data-meta');
    return o.text + (meta ? ' · ' + meta : '');
  }

  function showValue() {
    input.value = current();
    input.placeholder = placeholder();
    clear.hidden = pickOnly || !sel.value;
  }

  function paint() {
    var q = fold(input.value.trim());
    // While the box still shows the chosen value, list everything — you
    // opened it to change your mind, not to be shown your own answer.
    if (input.value === current()) q = '';
    // An option's secondary text (a coffee's roaster) is searchable too.
    shown = options().filter(function (o) {
      return !q || fold(o.text + ' ' + (o.getAttribute('data-meta') || '')).indexOf(q) !== -1;
    });
    if (active >= shown.length) active = shown.length - 1;
    list.innerHTML = shown.length
      ? shown.map(function (o, i) {
          var on = o.value === sel.value;
          return '<div class="combo-opt' + (on ? ' on' : '') + (i === active ? ' is-active' : '') + '" ' +
            'role="option" id="' + listId + '-' + i + '" aria-selected="' + on + '" data-i="' + i + '">' +
            '<span class="combo-opt-label">' + esc(o.text) + '</span>' +
            (o.getAttribute('data-meta') ? '<span class="combo-opt-meta is-text">' + esc(o.getAttribute('data-meta')) + '</span>' : '') +
            (on ? ICON.check : '') + '</div>';
        }).join('')
      : '<div class="combo-empty">' + esc(options().length
          ? t('Nothing matches') + ' “' + input.value.trim() + '”'
          : placeholder()) + '</div>';
    // Browsing with a finger and no keyboard yet: say how to start typing.
    // A <label> for the field rather than a clickable row: tapping it
    // focuses the field natively, which iOS treats as a real focus and
    // answers with the keyboard.
    if (browsing && !pickOnly) {
      list.insertAdjacentHTML('afterbegin', '<label class="combo-hint" for="' + input.id + '">' +
        ICON.search + '<span>' + esc(t('Tap to search')) + '</span></label>');
    }
    input.setAttribute('aria-activedescendant', active >= 0 ? listId + '-' + active : '');
    var a = list.querySelector('.is-active');
    if (a) a.scrollIntoView({ block: 'nearest' });
  }

  function open() {
    var opening = list.hidden;
    if (opening) {
      active = -1;
      list.hidden = false;
      field.classList.add('open');
      input.setAttribute('aria-expanded', 'true');
    }
    paint();
    if (opening) fit();
  }
  /* The list lives inside the sheet's scrolling body, so a field near the
     bottom of the visible area — Brewing method or Grinder when the sheet
     first opens — had its list clipped exactly where the Cancel / Save
     footer begins. Scroll the form just enough for the list to clear it;
     if the form can't scroll that far, open the list upward instead. */
  function fit() {
    var scroller = wrap.closest('.sheet-body');
    wrap.classList.remove('drop-up');
    list.style.maxHeight = '';
    if (!scroller) return;
    if (phoneWidth.matches) { lift(scroller); return; }
    var sb = scroller.getBoundingClientRect();
    var fr = field.getBoundingClientRect();
    // A clear gap, not flush: a list sitting on the footer's edge reads as
    // running underneath it.
    var over = list.getBoundingClientRect().bottom - sb.bottom + 16;
    if (over <= 0) return;
    var room = scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop;
    // Never scroll the field itself out of view to make room.
    var canScroll = Math.min(room, fr.top - sb.top - 8);
    if (canScroll >= over) { scroller.scrollTop += over; return; }
    var below = sb.bottom - fr.bottom - 12, above = fr.top - sb.top - 12;
    if (above > below) {
      wrap.classList.add('drop-up');
      list.style.maxHeight = Math.max(120, above) + 'px';
    } else {
      if (canScroll > 0) { scroller.scrollTop += canScroll; below += canScroll; }
      list.style.maxHeight = Math.max(120, below) + 'px';
    }
  }
  function lift(scroller) {
    list.style.maxHeight = Math.max(160, liftField(scroller, box, field, list)) + 'px';
  }
  function close() {
    var wasOpen = !list.hidden;
    wrap.classList.remove('drop-up');
    list.style.maxHeight = '';
    list.hidden = true;
    if (wasOpen && phoneWidth.matches) dropLift();
    field.classList.remove('open');
    input.setAttribute('aria-expanded', 'false');
    // Locked again, so the next tap opens the list without a keyboard.
    input.readOnly = true;
    browsing = false;
    showValue();
  }
  function pick(value) {
    var changed = sel.value !== value;
    sel.value = value;
    close();
    if (changed) sel.dispatchEvent(new Event('change', { bubbles: true }));
  }

  /* How the field is reached decides how it opens. A finger opens the list
     to browse with no keyboard: on a phone the keyboard takes half the
     screen and leaves room for about three options. Tapping the field
     again switches to searching. A mouse or the Tab key goes straight to
     typing, since a physical keyboard costs no screen.

     iOS decides whether to show the keyboard at one moment only: when a
     tap moves focus onto a field that is editable right then. So browsing
     leaves the field unfocused, and the second tap makes it editable in
     pointerdown, before that tap's focus lands — a real focus onto an
     editable field, which is the one thing iOS answers with a keyboard.
     Unlocking a field that already has focus, or refocusing it from code,
     gets nothing. */
  var box = sel.closest('.field') || wrap;
  var touch = false, browsing = false, wantSearch = false;

  function browse() {
    browsing = true;
    input.readOnly = true;
    open();
  }
  function search() {
    // Nothing to type into: open the list for the arrow keys and Enter.
    if (pickOnly) { browsing = false; input.readOnly = true; open(); return; }
    browsing = false;
    input.readOnly = false;
    open();
    input.select();
  }

  box.addEventListener('pointerdown', function (ev) {
    touch = ev.pointerType === 'touch' || ev.pointerType === 'pen';
    // Pick-only: a second tap on the open field closes it, as a native
    // dropdown would, rather than switching to typing.
    if (pickOnly) {
      if (browsing && ev.target === input) { ev.preventDefault(); close(); }
      return;
    }
    // The second tap, on the field, its label, or the "Tap to search" row:
    // unlock now, so the focus this tap is about to cause is editable.
    if (browsing && (ev.target === input || ev.target.closest('label, .combo-hint'))) {
      wantSearch = true;
      input.readOnly = false;
    }
  }, true);

  input.readOnly = true;
  input.addEventListener('focus', function () {
    if (wantSearch || !touch) {
      wantSearch = false;
      search();
    } else {
      browse();
      // Hand focus back, so the next tap arrives on an unfocused field and
      // its focus is one iOS will raise the keyboard for.
      input.blur();
    }
    touch = false;
  });
  // A mouse click on a field still focused from a pick: no focus event is
  // coming, so open it for typing here.
  input.addEventListener('click', function () {
    if (list.hidden && document.activeElement === input) search();
  });
  // Typing highlights the first match, so Enter takes the best guess.
  input.addEventListener('input', function () { open(); active = 0; paint(); });
  input.addEventListener('blur', function () {
    // Browsing keeps the list open with nothing focused; only an outside
    // tap closes it (below).
    if (browsing) return;
    setTimeout(function () { if (document.activeElement !== input) close(); }, 0);
  });

  // While browsing nothing has focus, so there is no blur to close on.
  // Removes itself once the form it belongs to has gone.
  function outside(ev) {
    if (!wrap.isConnected) { document.removeEventListener('pointerdown', outside, true); return; }
    if (list.hidden || !browsing || box.contains(ev.target)) return;
    close();
  }
  document.addEventListener('pointerdown', outside, true);

  input.addEventListener('keydown', function (ev) {
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      ev.preventDefault();
      open();
      if (!shown.length) return;
      active = ev.key === 'ArrowDown'
        ? (active + 1) % shown.length
        : (active <= 0 ? shown.length - 1 : active - 1);
      paint();
    } else if (ev.key === 'Enter') {
      if (list.hidden) return;
      ev.preventDefault();
      if (shown[active]) pick(shown[active].value);
      else if (shown.length === 1) pick(shown[0].value);
    } else if (ev.key === 'Escape' && !list.hidden) {
      // Stop here: an Escape that reached the page would close the form.
      ev.preventDefault();
      ev.stopPropagation();
      close();
    }
  });
  // mousedown, not click: click lands after the input's blur has already
  // closed the list and the option is gone.
  list.addEventListener('mousedown', function (ev) {
    // The hint is a <label>; let it through so its tap reaches the field.
    if (ev.target.closest('.combo-hint')) return;
    // Anything else in the list must not steal focus from the field.
    ev.preventDefault();
    var opt = ev.target.closest('.combo-opt');
    if (!opt) return;
    var byTouch = touch;
    pick(shown[Number(opt.getAttribute('data-i'))].value);
    // On a phone, dismiss the keyboard once the choice is made — and leave
    // the field unfocused, so the next tap browses again.
    if (byTouch) input.blur();
  });
  wrap.querySelector('.combo-toggle').addEventListener('mousedown', function (ev) {
    ev.preventDefault();
    if (!list.hidden) { close(); if (touch) input.blur(); return; }
    // Opened by the chevron with a finger: browse, and never focus — the
    // chevron is not the field, and should not bring a keyboard.
    if (touch) { touch = false; browse(); }
    else if (document.activeElement === input) search();
    else input.focus();
  });
  clear.addEventListener('mousedown', function (ev) {
    ev.preventDefault();
    var byTouch = touch;
    pick('');
    if (byTouch) input.blur();
  });

  sel._comboSync = showValue;
  showValue();
}

// For code that sets a select's value directly: that fires no event, so
// the field on top has to be told to show the new value.
function syncCombo(sel) {
  if (sel && sel._comboSync) sel._comboSync();
}

function entitySelect(type, value, id, placeholder) {
  var list = coll(type).slice().sort(function (a, b) { return a.name.localeCompare(b.name); });
  var opts = '<option value="">' + esc(placeholder || '— none —') + '</option>';
  list.forEach(function (e) {
    opts += '<option value="' + esc(e.id) + '"' + (e.id === value ? ' selected' : '') + '>' + esc(e.name) + '</option>';
  });
  return '<div class="with-add">' +
    '<select class="inp" id="' + id + '" data-role="' + type + '" data-search>' + opts + '</select>' +
    '<button type="button" class="addbtn" data-action="quick-add" data-type="' + type + '" ' +
      'title="' + esc(t('Add ' + ENTITIES[type].label.toLowerCase())) + '">' + ICON.plus + '</button>' +
  '</div>';
}

/* The recipe form has no roaster field: the roaster belongs to the Coffee,
   so asking for it here only gave the same fact a second place to disagree.
   Each coffee carries its roaster as secondary text in the picker instead —
   that keeps same-named coffees from different roasters apart, and typing a
   roaster's name still narrows the list to its coffees. */
function coffeeSelectHTML(value) {
  var list = coll('coffee').slice().sort(function (a, b) { return a.name.localeCompare(b.name); });
  // Deliberately unselected to start: the coffee is the one field worth a
  // conscious choice every time, and quietly defaulting to whichever coffee
  // sorts first is how a recipe ends up filed under the wrong bag.
  var opts = '<option value="">' + t('Select a coffee…') + '</option>';
  list.forEach(function (c) {
    var roaster = roasterNameOf(c);
    opts += '<option value="' + esc(c.id) + '"' + (roaster ? ' data-meta="' + esc(roaster) + '"' : '') +
      (c.id === value ? ' selected' : '') + '>' + esc(c.name) + '</option>';
  });
  return '<div class="with-add">' +
    '<select class="inp" id="f-coffee-sel" data-role="coffee" data-search>' + opts + '</select>' +
    '<button type="button" class="addbtn" data-action="quick-add" data-type="coffee" ' +
      'title="' + esc(t('Add coffee')) + '">' + ICON.plus + '</button>' +
  '</div>';
}

/* Step builder for a recipe style: a timeline you edit in place, so the whole
   brew reads top to bottom while you're writing it. Rows keep the order you
   put them in rather than re-sorting as you type — a list that rearranges
   itself mid-keystroke is unusable — and a hint flags any time that isn't
   later than the one above it, which is the case worth catching. */
// Adding, removing or moving a step redraws only the step list, not the
// whole page — rebuilding the page blinked it and replayed its entrance.
// Falls back to a full repaint if the list isn't on screen.
function repaintStyleSteps(m) {
  var box = m && m.el && m.el.querySelector('#styleSteps');
  if (!box) { renderModals(); return; }
  box.innerHTML = styleStepsSectionHTML(m.draft);
}

function styleStepsSectionHTML(d) {
  var head = '<div class="form-sep-label">' + esc(t('Brewing steps')) + '</div>';

  if (hasFormula(d.id)) {
    return head + '<p class="hint" style="margin:0">' + esc(t('This style’s steps come from its built-in formula and rescale to each recipe’s dose and water automatically — there’s nothing to write by hand.')) + '</p>';
  }

  if (!d.steps || !d.steps.length) d.steps = [{ t: '', label: '', water: '' }];
  // Older styles kept their amounts in the wording; show them as numbers.
  d.steps = withStepWater(d.steps);
  var last = d.steps.length - 1;

  var rows = d.steps.map(function (s, i) {
    return '<li class="stepbuild-row" data-i="' + i + '">' +
      '<span class="stepbuild-mark">' + (i + 1) + '</span>' +
      '<input class="inp stepbuild-t" data-s="t" value="' + esc(s.t || '') + '" ' +
        'placeholder="0:45" inputmode="numeric" autocomplete="off" data-time aria-label="' + esc(tf('Step {n} time', { n: i + 1 })) + '" />' +
      '<input class="inp stepbuild-l" data-s="label" value="' + esc(s.label || '') + '" ' +
        'placeholder="' + esc(t('What to do at this point')) + '" aria-label="' + esc(t('Step')) + ' ' + (i + 1) + '" />' +
      '<input class="inp stepbuild-w" data-s="water" value="' + esc(s.water ? s.water : '') + '" ' +
        'placeholder="+ g" inputmode="decimal" aria-label="' + esc(t('Water added at step')) + ' ' + (i + 1) + ' (g)" />' +
      '<span class="stepbuild-tools">' +
        '<button type="button" class="iconbtn" data-action="style-step-move" data-i="' + i + '" data-dir="-1" ' +
          'aria-label="' + esc(tf('Move step {n} earlier', { n: i + 1 })) + '"' + (i === 0 ? ' disabled' : '') + '>' + ICON.chevUp + '</button>' +
        '<button type="button" class="iconbtn" data-action="style-step-move" data-i="' + i + '" data-dir="1" ' +
          'aria-label="' + esc(tf('Move step {n} later', { n: i + 1 })) + '"' + (i === last ? ' disabled' : '') + '>' + ICON.chevDown + '</button>' +
        // A lone step can't be removed — the builder always keeps one row
        // to write in — so it shows no delete; its place is kept so the
        // arrows stay where they are.
        (last === 0
          ? '<span class="iconbtn stepbuild-nodel" aria-hidden="true"></span>'
          : '<button type="button" class="iconbtn danger" data-action="style-step-del" data-i="' + i + '" ' +
              'aria-label="' + esc(tf('Remove step {n}', { n: i + 1 })) + '">' + ICON.close + '</button>') +
      '</span>' +
    '</li>';
  }).join('');

  return head +
    '<p class="hint" style="margin:0 0 14px">' + esc(t('Every recipe on this style follows these steps, so you only write them once. Give each pour the water it adds — recipes scale the pours to their own water.')) + '</p>' +
    '<ol class="stepbuild">' + rows + '</ol>' +
    (stepsOutOfOrder(d.steps)
      ? '<p class="hint stepbuild-warn">' + ICON.arrowDown + esc(t('Some times run backwards — reorder the steps so the brew reads start to finish.')) + '</p>'
      : '') +
    '<div class="steps-tools">' +
      '<button type="button" class="btn btn-ghost btn-sm" data-action="style-step-add">' + ICON.plus + esc(t('Add step')) + '</button>' +
    '</div>';
}

// Numbers as they're typed: "15,5" is fifteen and a half here, not an error.
// Blank stays blank; anything else that isn't a number comes back NaN.
function numIn(v) {
  v = String(v == null ? '' : v).trim().replace(',', '.');
  if (!v) return '';
  var n = Number(v);
  return isFinite(n) ? n : NaN;
}

function tf(s, vars) {
  var out = t(s);
  for (var k in vars) out = out.split('{' + k + '}').join(vars[k]);
  return out;
}

// What's wrong with a written schedule, or ''. Steps arrive with blank rows
// already dropped and water already read by numIn. needWater: the brew
// starts by pouring, so at least one step has to say how much.
// The first thing wrong with a list of steps, as { text, step, key } —
// which step (1-based) and which of its fields — or '' when all is well.
function stepsProblem(steps, needWater) {
  var prev = -1;
  for (var i = 0; i < steps.length; i++) {
    var st = steps[i], at = secondsOf(st.t), n = i + 1;
    if (at === null) return { text: tf('Step {n} needs a time, like 0:45.', { n: n }), step: n, key: 't' };
    if (at <= prev) return { text: tf('Step times have to run forward — check step {n}.', { n: n }), step: n, key: 't' };
    prev = at;
    if (!st.label) return { text: tf('Step {n} needs a description.', { n: n }), step: n, key: 'label' };
    if (st.water !== '' && !(st.water >= 0)) return { text: tf('Step {n}: water has to be grams, like 50.', { n: n }), step: n, key: 'water' };
  }
  if (needWater && steps.length && !steps.some(function (st) { return st.water > 0; })) {
    return { text: t('Add the water each pour adds (g), so the timer can follow along.'), step: 1, key: 'water' };
  }
  return '';
}

/* ---- field errors ----
   A form's problem is shown under the field it is about: the field ringed
   in the error colour, the message beneath it (announced, role=alert), and
   the form scrolled to it. Changing the field clears it. A problem with no
   field on screen still falls back to a toast. */
function clearFieldErrors(root) {
  if (!root) return;
  [].forEach.call(root.querySelectorAll('.field-err'), function (p) { p.remove(); });
  [].forEach.call(root.querySelectorAll('[aria-invalid="true"]'), function (c) {
    c.removeAttribute('aria-invalid');
    c.removeAttribute('aria-errormessage');
  });
  [].forEach.call(root.querySelectorAll('.is-invalid'), function (c) { c.classList.remove('is-invalid'); });
}

function showFieldError(m, target, text) {
  var root = m && m.el;
  var el = root && target ? (typeof target === 'string' ? root.querySelector(target) : target) : null;
  if (!el) { toast(text); return; }
  clearFieldErrors(root);
  // An enhanced select is shown as its combobox; the error belongs there.
  var ctrl = el.tagName === 'SELECT' && el.hasAttribute('data-enhanced') && document.getElementById(el.id + '-q') || el;
  var holder = ctrl.closest('.field, .stepbuild-row') || ctrl.parentNode;
  var box = ctrl.closest('.combo-field, .inp-ratio');
  var msg = document.createElement('p');
  msg.className = 'field-err';
  msg.id = 'err-' + (ctrl.id || 'field');
  msg.setAttribute('role', 'alert');
  msg.innerHTML = ICON.alert + '<span>' + esc(text) + '</span>';
  holder.appendChild(msg);
  ctrl.setAttribute('aria-invalid', 'true');
  ctrl.setAttribute('aria-errormessage', msg.id);
  if (box) box.classList.add('is-invalid');
  holder.scrollIntoView({ block: 'center', behavior: reduceMotion.matches ? 'auto' : 'smooth' });
  // A plain field takes focus so the fix starts at once; a combobox would
  // pop its list open over the message, so it is only scrolled to.
  if (!box || !box.classList.contains('combo-field')) ctrl.focus({ preventScroll: true });
  function clear() {
    msg.remove();
    ctrl.removeAttribute('aria-invalid');
    ctrl.removeAttribute('aria-errormessage');
    if (box) box.classList.remove('is-invalid');
    ctrl.removeEventListener('input', clear);
    el.removeEventListener('change', clear);
  }
  ctrl.addEventListener('input', clear);
  el.addEventListener('change', clear);
}

// True when any filled-in time is not later than the filled-in time before it.
function stepsOutOfOrder(steps) {
  var prev = -1, bad = false;
  (steps || []).forEach(function (s) {
    var sec = secondsOf(s.t);
    if (sec === null) return;
    if (sec <= prev) bad = true;
    prev = sec;
  });
  return bad;
}

function openRecipeForm(existing) {
  var m = {
    draft: existing
      ? JSON.parse(JSON.stringify(existing))
      : blankRecipe(),
    capture: function () { readRecipeForm(m); },
    render: function () { return buildRecipeForm(m); }
  };
  openModal(m);
}

function buildRecipeForm(m) {
  var d = m.draft;
  var body =
    '<div class="field" id="coffeeField"><label for="f-coffee-sel">' + esc(t('Coffee')) + '</label>' +
      coffeeSelectHTML(d.coffeeId) + '</div>' +
    '<div class="field"><label for="f-method-sel">' + esc(t('Brewing method')) + '</label>' + entitySelect('method', d.methodId, 'f-method-sel', t('Select a method…')) + '</div>' +
    '<div class="field"><label for="f-style-sel">' + esc(t('Recipe style')) + '</label>' + entitySelect('style', d.styleId, 'f-style-sel', t('Select a style…')) +
      '<div class="hint">' + esc(t('Pouring steps always follow the chosen recipe style. Add a style to build your own step-by-step schedule.')) + '</div></div>' +
    '<div class="row row-2">' +
      '<div class="field"><label for="f-grinder-sel">' + esc(t('Grinder')) + '</label>' + entitySelect('grinder', d.grinderId, 'f-grinder-sel', t('Select a grinder…')) + '</div>' +
      '<div class="field"><label for="f-grind">' + esc(t('Grind size')) + '</label>' +
        '<input class="inp" id="f-grind" value="' + esc(d.grindSize) + '" placeholder="' + esc(t('e.g. 75 clicks')) + '" /></div>' +
    '</div>' +

    '<div class="form-sep-label">' + esc(t('Brew parameters')) + '</div>' +
    // Dose and water, then temperature and time: pairs on a phone, one row
    // of four on a wide screen.
    '<div class="row row-4">' +
      '<div class="field"><label for="f-dose">' + esc(t('Coffee dose (g)')) + '</label>' +
        '<input class="inp" id="f-dose" value="' + esc(d.dose) + '" placeholder="15" inputmode="decimal" /></div>' +
      '<div class="field"><label for="f-water">' + esc(t('Water (g)')) + '</label>' +
        '<input class="inp" id="f-water" value="' + esc(d.water) + '" placeholder="250" inputmode="decimal" /></div>' +
      '<div class="field"><label for="f-temp">' + esc(t('Temperature (°C)')) + '</label>' +
        '<input class="inp" id="f-temp" value="' + esc(d.temp) + '" placeholder="94" inputmode="decimal" /></div>' +
      '<div class="field"><label for="f-time">' + esc(t('Total brew time')) + '</label>' +
        '<input class="inp" id="f-time" value="' + esc(d.brewTime) + '" placeholder="3:30" inputmode="numeric" autocomplete="off" data-time /></div>' +
    '</div>' +
    '<div class="field"><label>' + esc(t('Ratio')) + '</label>' +
      '<div class="inp" style="display:flex;align-items:center;background:var(--surface-sunken);border-style:dashed">' +
        '<span id="ratioOut" class="ratio-hint">' + ratio(d.dose, d.water) + '</span></div></div>' +

    // No pouring steps here: they belong to the recipe style, and are
    // written there (Recipe style › +).
    '<div class="form-sep-label">' + esc(t('Finishing touches')) + '</div>' +
    '<div class="field"><label>' + esc(t('Cup score')) + '</label>' +
      '<div class="rate" id="rateWrap">' +
        [1, 2, 3, 4, 5].map(function (i) {
          return '<button type="button" class="' + (i <= (d.rating || 0) ? 'on' : '') + '" data-action="rate" data-v="' + i + '" aria-label="' + esc(t('Rate') + ' ' + i) + '">' +
            iconBean(i <= (d.rating || 0)) + '</button>';
        }).join('') +
      '</div></div>' +
    '<div class="field"><label for="f-notes">' + esc(t('Personal notes')) + '</label>' +
      '<textarea class="inp" id="f-notes" placeholder="' + esc(t('What worked, what to change next time…')) + '">' + esc(d.notes) + '</textarea></div>' +
    '<div class="field"><label for="f-name">' + esc(t('Custom title (optional)')) + '</label>' +
      '<input class="inp" id="f-name" value="' + esc(d.name) + '" placeholder="' + esc(t('Defaults to the coffee name')) + '" /></div>';

  var foot = '<button class="btn btn-ghost" data-action="close-modal">' + esc(t('Cancel')) + '</button>' +
    '<button class="btn btn-primary" data-action="save-recipe">' + esc(t(d.id ? 'Save changes' : 'Save recipe')) + '</button>';

  var el = sheet({ title: t(d.id ? 'Edit recipe' : 'New recipe'), body: body, foot: foot });

  // live ratio
  var dose = el.querySelector('#f-dose'), water = el.querySelector('#f-water'), out = el.querySelector('#ratioOut');
  function upd() { out.textContent = ratio(dose.value, water.value); }
  dose.addEventListener('input', upd);
  water.addEventListener('input', upd);

  enhanceSelects(el);
  return el;
}

function readRecipeForm(m) {
  var el = m.el;
  if (!el) return;
  var d = m.draft, q = function (s) { return el.querySelector(s); };
  d.coffeeId = q('#f-coffee-sel').value;
  d.methodId = q('#f-method-sel').value;
  d.grinderId = q('#f-grinder-sel').value;
  d.styleId = q('#f-style-sel').value;
  d.grindSize = q('#f-grind').value.trim();
  d.dose = q('#f-dose').value.trim();
  d.water = q('#f-water').value.trim();
  d.temp = q('#f-temp').value.trim();
  d.brewTime = normTime(q('#f-time').value);
  d.notes = q('#f-notes').value;
  d.name = q('#f-name').value.trim();
  // Steps aren't edited here any more; a recipe saved before that keeps
  // the ones it has.
  d.steps = d.steps || [];
}

/* What a recipe has to carry for its page, its timer and the timer's
   drawing to all agree, by the kind of brew. Checked on save, so nothing
   turns up missing halfway through a pour. Returns a message, or ''. */
function recipeProblem(d) {
  function at(field, text) { return { text: text, field: field }; }
  if (!d.coffeeId) return at('#f-coffee-sel', t('Pick a coffee first.'));
  if (!d.methodId) return at('#f-method-sel', t('Pick a brewing method.'));
  var ty = methodType(findIn('method', d.methodId));
  var noPours = ty === 'Espresso' || ty === 'Moka pot';
  var nan = isNaN(d.dose) ? '#f-dose' : isNaN(d.water) ? '#f-water' : isNaN(d.temp) ? '#f-temp' : '';
  if (nan) return at(nan, t('Dose, water and temperature have to be numbers.'));
  if (d.brewTime && secondsOf(d.brewTime) === null) return at('#f-time', t('Write the brew time as minutes:seconds, like 3:30.'));
  if (!(d.dose > 0)) return at('#f-dose', t('Add the coffee dose.'));
  if (!noPours && !(d.water > 0)) return at('#f-water', t('Add the water.'));
  if (!styleProvidesSteps(d.styleId)) {
    // Steps saved on the recipe itself, from before styles carried them;
    // the form no longer shows them, so there is no field to point at.
    var bad = stepsProblem(d.steps, !noPours);
    if (bad) return at(null, bad.text);
    var poured = d.steps.reduce(function (a, s) { return a + (Number(s.water) || 0); }, 0);
    if (poured && d.water > 0 && Math.round(poured) !== Math.round(d.water)) {
      return at('#f-water', tf('The pours add up to {a} g, but the water is {b} g — make them match.', { a: poured, b: d.water }));
    }
  }
  if (!timerPlan(d)) {
    return at('#f-time', t(ty === 'Espresso' ? 'Add the shot time.' : 'Add the total brew time, or pick a recipe style with steps.'));
  }
  if (ty === 'Pour over' && !effectiveSteps(d).some(function (s) { return Number(s.water) > 0; })) {
    return at('#f-style-sel', t('Pick a recipe style with pouring steps, so the timer can follow along.'));
  }
  return '';
}

function saveRecipe(m) {
  readRecipeForm(m);
  var d = m.draft;
  ['dose', 'water', 'temp'].forEach(function (k) { d[k] = numIn(d[k]); });

  if (styleProvidesSteps(d.styleId)) {
    // The style owns the schedule — computed live from a formula, or written
    // once on the style itself. Either way there's nothing to store here.
    d.steps = [];
  } else {
    d.steps = d.steps.filter(function (s) { return s.label || s.water || s.t; });
    d.steps.forEach(function (s) { s.water = numIn(s.water); });
  }
  var problem = recipeProblem(d);
  if (problem) { showFieldError(m, problem.field, problem.text); return; }
  d.steps.forEach(function (s) { if (s.water === '') s.water = 0; });

  var now = Date.now();
  if (d.id) {
    var existing = recipeById(d.id);
    for (var k in d) if (Object.prototype.hasOwnProperty.call(d, k)) existing[k] = d[k];
    existing.updatedAt = now;
  } else {
    d.id = uid('rec');
    d.createdAt = now;
    d.updatedAt = now;
    state.recipes.push(d);
  }
  save();
  closeModal();
  toast(t('Recipe saved.'));

  var target = '#/r/' + encodeURIComponent(d.id);
  if (location.hash.indexOf('#/r/') === 0 && location.hash !== target) {
    location.hash = target;          // came from another recipe's page — follow the saved one
  } else {
    render();                        // stay where we are, refreshed
  }
}

/* ---------------------------------------------------------
   9b. Label scan — read a coffee bag with on-device OCR

   Everything here runs in the browser: Tesseract is fetched from a CDN
   the first time Scan is tapped (never on cold start) and its language
   data is cached in IndexedDB afterwards, so no photo and no key ever
   leaves the device.

   OCR gives back raw text, not fields, so the value of this section is
   the parsing below it. Two tiers: labelled lines ("Processo: Natural")
   are read directly, and whatever is left is matched against the closed
   vocabularies a coffee bag actually uses. Anything it can't place is
   still shown as raw text to copy from, and nothing is written to the
   form until it's confirmed.
   --------------------------------------------------------- */

var TESSERACT_SRC = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';
var tesseractLoad = null;

function loadTesseract() {
  if (window.Tesseract) return Promise.resolve(window.Tesseract);
  if (tesseractLoad) return tesseractLoad;
  tesseractLoad = new Promise(function (resolve, reject) {
    var s = document.createElement('script');
    s.src = TESSERACT_SRC;
    s.async = true;
    s.onload = function () {
      if (window.Tesseract) resolve(window.Tesseract);
      else reject(new Error('tesseract-missing'));
    };
    // Null the cache on failure so a later tap retries rather than
    // resolving against a promise that already rejected.
    s.onerror = function () { tesseractLoad = null; reject(new Error('tesseract-network')); };
    document.head.appendChild(s);
  });
  return tesseractLoad;
}

/* A phone photo of a bag is the worst case for OCR: 12 megapixels of
   curved foil, often with light type on a dark background. Scaling down,
   flattening to grey, stretching the contrast to the full range and
   inverting dark bags so the engine always sees dark-on-light buys more
   accuracy than any engine setting does. */
/* Tesseract wants roughly 30px of cap height. The spec panel on a bag is
   often 2mm type, so the frame is what decides whether it is readable at
   all: fill it with the label and 2mm lands near 40px here; include the
   whole bag and the shelf behind it and the same text falls under 15px,
   which no engine setting recovers. Raised from 1600 for a little more
   headroom, but kept well short of the original photo — the cost is paid
   twice now that two layout passes run. */
var SCAN_MAX_EDGE = 2000;

// crop: the part of the photo to read, as fractions of it ({x, y, w, h});
// none reads the whole photo.
function prepScanImage(file, crop) {
  return new Promise(function (resolve, reject) {
    var url = URL.createObjectURL(file);
    var img = new Image();
    img.onload = function () {
      URL.revokeObjectURL(url);
      var sx = 0, sy = 0, sw = img.width, sh = img.height;
      if (crop) {
        sx = Math.round(crop.x * img.width); sy = Math.round(crop.y * img.height);
        sw = Math.max(1, Math.round(crop.w * img.width)); sh = Math.max(1, Math.round(crop.h * img.height));
      }
      var scale = Math.min(1, SCAN_MAX_EDGE / Math.max(sw, sh));
      var w = Math.max(1, Math.round(sw * scale));
      var h = Math.max(1, Math.round(sh * scale));
      var cv = document.createElement('canvas');
      cv.width = w; cv.height = h;
      var ctx = cv.getContext('2d');
      ctx.drawImage(img, sx, sy, sw, sh, 0, 0, w, h);
      // PaddleOCR reads the photo as it is; the clean-up below is for
      // Tesseract, the fallback.
      var raw = document.createElement('canvas');
      raw.width = w; raw.height = h;
      raw.getContext('2d').drawImage(cv, 0, 0);

      var data, px;
      try {
        data = ctx.getImageData(0, 0, w, h);
      } catch (e) {
        // Shouldn't happen for a local file, but never fail the scan over
        // preprocessing — the untouched canvas still reads.
        resolve({ canvas: cv, raw: raw, inverted: false });
        return;
      }
      px = data.data;
      var i, lum, min = 255, max = 0, sum = 0, n = px.length / 4;
      for (i = 0; i < px.length; i += 4) {
        lum = (px[i] * 0.299 + px[i + 1] * 0.587 + px[i + 2] * 0.114) | 0;
        px[i] = px[i + 1] = px[i + 2] = lum;
        if (lum < min) min = lum;
        if (lum > max) max = lum;
        sum += lum;
      }
      var span = Math.max(1, max - min);
      // A mostly-dark frame means a dark bag with light type on it.
      var invert = (sum / n) < 115;
      for (i = 0; i < px.length; i += 4) {
        lum = ((px[i] - min) * 255 / span) | 0;
        if (invert) lum = 255 - lum;
        px[i] = px[i + 1] = px[i + 2] = lum;
      }
      ctx.putImageData(data, 0, 0);
      resolve({ canvas: cv, raw: raw, inverted: invert });
    };
    img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('decode')); };
    img.src = url;
  });
}

/* Portuguese only. Pairing it with eng made the two dictionaries compete
   over the same Latin script and cost accuracy on the 95% of these bags
   that are Portuguese; an English bag still reads, just without a
   matching dictionary behind it. */
var SCAN_LANG = 'por';

function inkLength(data) {
  return ((data && data.text) || '').replace(/\s+/g, '').length;
}

/* Two layout passes, always — not one with a fallback.

   A bag is not a page of prose: auto analysis (PSM 3) groups lines well,
   which is what picking the name out by text height depends on, while
   sparse mode (PSM 11) finds scattered small print that auto misses
   entirely — and on these bags the altitude, process and variety are
   exactly that small print. Running only the first, as this did, meant
   the fields most worth having were the ones most likely to be dropped.

   The passes are combined rather than chosen between: line structure
   comes from whichever read more, and the text of both is concatenated so
   vocabulary matching gets every character either pass managed to see. */
function runScanOCR(canvas, onProgress) {
  function report(pass, p) {
    if (onProgress) onProgress(pass * 0.5 + Math.max(0, Math.min(1, p || 0)) * 0.5);
  }
  return loadTesseract().then(function (T) {
    var worker, autoData;
    var pass = 0;
    return T.createWorker(SCAN_LANG, 1, {
      logger: function (msg) {
        if (msg.status === 'recognizing text') report(pass, msg.progress);
      }
    }).then(function (w) {
      worker = w;
      return worker.recognize(canvas);
    }).then(function (res) {
      autoData = res.data;
      pass = 1;
      return worker.setParameters({ tessedit_pageseg_mode: '11' });
    }).then(function () {
      return worker.recognize(canvas);
    }).then(function (res) {
      var sparse = res.data;
      var best = inkLength(sparse) > inkLength(autoData) ? sparse : autoData;
      return {
        text: ((autoData && autoData.text) || '') + '\n' + ((sparse && sparse.text) || ''),
        lines: (best && best.lines) || []
      };
    }).then(function (data) {
      return worker.terminate().then(function () { return data; });
    }, function (err) {
      if (worker) { try { worker.terminate(); } catch (e) { /* already gone */ } }
      throw err;
    });
  });
}

/* ---- PaddleOCR ----
   Tesseract was made for scanned pages and reads a coffee bag — dark foil,
   curved, artwork behind the type — badly or not at all. PaddleOCR is made
   for text in photos: it finds the lines first, then reads each one, and
   its compact v6 model handles Portuguese accents. It runs on the phone
   through ONNX Runtime: the runtime comes from the CDN, the two model
   files (about 6 MB) are served with the app and kept in the cache after
   the first scan. Tesseract stays as the fallback if any of it won't load. */
var ORT_SRC = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/ort.wasm.min.js';
var ORT_WASM = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/';
var PADDLE_SRC = 'https://cdn.jsdelivr.net/npm/esearch-ocr@8.5.2/dist/esearch-ocr.js';
var PADDLE_MODELS = { det: 'ocr/ppocr6_tiny_det.onnx', rec: 'ocr/ppocr6_tiny_rec.onnx', dic: 'ocr/tiny_dic.txt' };
var PADDLE_CACHE = 'brew-ocr-v6-tiny';
var paddleLoad = null;

function loadScript(src) {
  return new Promise(function (resolve, reject) {
    var el = document.createElement('script');
    el.src = src; el.async = true;
    el.onload = resolve;
    el.onerror = function () { reject(new Error('paddle-network')); };
    document.head.appendChild(el);
  });
}

// A model file, from the cache when this phone has fetched it before.
function fetchModel(path) {
  var url = new URL(path, document.baseURI).href;
  function net() {
    return fetch(url).then(function (r) {
      if (!r.ok) throw new Error('paddle-network');
      return r;
    });
  }
  if (!window.caches) return net().then(function (r) { return r.arrayBuffer(); });
  return caches.open(PADDLE_CACHE).then(function (cache) {
    return cache.match(url).then(function (hit) {
      if (hit) return hit;
      return net().then(function (r) { cache.put(url, r.clone()).catch(function () {}); return r; });
    });
  }).then(function (r) { return r.arrayBuffer(); });
}

function loadPaddle() {
  if (paddleLoad) return paddleLoad;
  paddleLoad = Promise.all([
    window.ort ? Promise.resolve() : loadScript(ORT_SRC),
    import(PADDLE_SRC),
    fetchModel(PADDLE_MODELS.det),
    fetchModel(PADDLE_MODELS.rec),
    fetchModel(PADDLE_MODELS.dic)
  ]).then(function (got) {
    var ort = window.ort;
    ort.env.wasm.wasmPaths = ORT_WASM;
    // Threads need a cross-origin-isolated page, which GitHub Pages isn't.
    ort.env.wasm.numThreads = 1;
    var reader = { rec: null };
    return got[1].init({
      ort: ort,
      // Plain ArrayBuffers: the library tests anything else against
      // SharedArrayBuffer, which doesn't exist on a page like this one.
      det: { input: got[2] },
      rec: {
        input: got[3],
        decodeDic: new TextDecoder().decode(got[4]),
        optimize: { space: false },
        on: function (i, r, total) { if (reader.progress) reader.progress((i + 1) / Math.max(1, total)); }
      }
    }).then(function (ocr) { reader.ocr = ocr; return reader; });
  });
  paddleLoad.catch(function () { paddleLoad = null; });
  return paddleLoad;
}

/* PaddleOCR reports each run of text on its own, with where it sits, so a
   label and its value side by side ("ORIGEM" · "Carmo de Minas – MG") come
   back as two lines. Rows are put back together by height, left to right,
   so the parser sees "ORIGEM Carmo de Minas – MG" as the bag printed it.
   The separate lines, with their sizes, still go to the name picker. */
function paddleToData(res) {
  var items = (res && res.src || []).filter(function (l) {
    return l.text && l.text.trim() && (l.mean == null || l.mean >= 0.5);
  }).map(function (l) {
    var xs = l.box.map(function (p) { return p[0]; }), ys = l.box.map(function (p) { return p[1]; });
    var y0 = Math.min.apply(null, ys), y1 = Math.max.apply(null, ys);
    // The line's own tilt, from its top edge (↖ to ↗), and its true height
    // across that tilt rather than its bounding box.
    var dx = l.box[1][0] - l.box[0][0], slope = dx > 4 ? (l.box[1][1] - l.box[0][1]) / dx : 0;
    var lh = Math.hypot(l.box[3][0] - l.box[0][0], l.box[3][1] - l.box[0][1]) || (y1 - y0);
    return { text: l.text.trim(), conf: l.mean || 0, x0: Math.min.apply(null, xs), x1: Math.max.apply(null, xs),
      y0: y0, y1: y1, cy: (y0 + y1) / 2, cx: (Math.min.apply(null, xs) + Math.max.apply(null, xs)) / 2,
      h: y1 - y0, lh: lh, slope: Math.max(-0.5, Math.min(0.5, slope)) };
  });
  // Rows are followed left to right, each piece joining the row it carries
  // on from. On a tilted photo or a curved bag a label and its value sit at
  // different heights — far enough that the row below can look closer — so
  // the row's line is extended along its own tilt to where the piece
  // starts, and the piece has to land on that.
  items.sort(function (a, b) { return a.x0 - b.x0; });
  var rows = [];
  items.forEach(function (it) {
    var best = null, bestD = Infinity;
    rows.forEach(function (row) {
      var last = row.items[row.items.length - 1];
      if (last.x1 > it.x0 + it.lh * 0.5) return;
      var slope = (last.slope + it.slope) / 2;
      var d = Math.abs(it.cy - (last.cy + slope * (it.cx - last.cx)));
      if (d < 0.5 * Math.min(last.lh, it.lh) && d < bestD) { bestD = d; best = row; }
    });
    if (best) best.items.push(it);
    else rows.push({ items: [it] });
  });
  rows.forEach(function (r) {
    r.cy = r.items.reduce(function (a, it) { return a + it.cy; }, 0) / r.items.length;
    r.y0 = Math.min.apply(null, r.items.map(function (it) { return it.y0; }));
  });
  rows.sort(function (a, b) { return a.y0 - b.y0; });
  var text = rows.map(function (r) {
    return r.items.map(function (it) { return it.text; }).join(' ');
  }).join('\n');
  items.sort(function (a, b) { return a.y0 - b.y0; });
  return {
    text: text,
    rows: rows.map(function (r) {
      return { text: r.items.map(function (it) { return it.text; }).join(' '),
        x0: Math.min.apply(null, r.items.map(function (it) { return it.x0; })),
        x1: Math.max.apply(null, r.items.map(function (it) { return it.x1; })),
        y0: r.y0, y1: Math.max.apply(null, r.items.map(function (it) { return it.y1; })),
        h: Math.max.apply(null, r.items.map(function (it) { return it.lh; })) };
    }),
    lines: items.map(function (it) {
      return { text: it.text, confidence: it.conf * 100, bbox: { x0: it.x0, y0: it.y0, x1: it.x1, y1: it.y1 } };
    }),
    engine: 'paddle'
  };
}

function runPaddleOCR(canvas, onProgress) {
  return loadPaddle().then(function (reader) {
    reader.progress = onProgress;
    return reader.ocr.ocr(canvas).then(function (res) {
      reader.progress = null;
      return paddleToData(res);
    });
  });
}

/* ---- parsing ---- */

function deaccent(s) {
  s = String(s == null ? '' : s);
  return s.normalize ? s.normalize('NFD').replace(/[\u0300-\u036f]/g, '') : s;
}
function scanNorm(s) { return deaccent(s).toLowerCase().replace(/\s+/g, ' ').trim(); }

// Canonical value first, then every spelling worth matching, English and
// Portuguese. Order is significant: the first hit wins, so the compound
// terms have to sit above the single words they contain.
var PROCESS_TERMS = [
  ['Anaerobic natural', ['anaerobic natural', 'natural anaerobico', 'natural anaerobio']],
  ['Anaerobic', ['anaerobic', 'anaerobico', 'anaerobia', 'anaerobiose', 'fermentacao anaerobica']],
  ['Carbonic maceration', ['carbonic maceration', 'maceracao carbonica']],
  ['Pulped natural', ['pulped natural', 'cereja descascado', 'despolpado', 'descascado', 'semi-washed', 'semi washed']],
  ['Wet hulled', ['wet hulled', 'giling basah']],
  ['Washed', ['fully washed', 'washed', 'lavado', 'lavada', 'via umida']],
  ['Honey', ['yellow honey', 'red honey', 'black honey', 'white honey', 'honey']],
  ['Fermented natural', ['natural fermentado', 'fermented natural', 'natural fermentation']],
  ['Natural', ['natural', 'via seca', 'dry process']],
  ['Induced fermentation', ['fermentacao induzida', 'induced fermentation', 'koji', 'lactic fermentation']]
];

var VARIETAL_TERMS = ['Bourbon Amarelo', 'Bourbon Vermelho', 'Bourbon Rosa',
  'Catuaí Amarelo', 'Catuaí Vermelho', 'Catucaí Amarelo', 'Catucaí Vermelho',
  'Bourbon', 'Yellow Bourbon', 'Red Bourbon', 'Caturra', 'Catuaí', 'Catucaí',
  'Mundo Novo', 'Typica', 'Geisha', 'Gesha', 'SL28', 'SL34', 'Heirloom', 'Pacamara', 'Maragogipe',
  'Icatu', 'Obatã', 'Arara', 'Acaiá', 'Topázio', 'Paraíso', 'Ouro Amarelo', 'Sarchimor', 'Villa Sarchi',
  'Pacas', 'Castillo', 'Caturrão', 'Rubi', 'Tupi', 'Laurina', 'Pink Bourbon'];

var ROAST_TERMS = [
  ['Medium-light', ['medium-light', 'medium light', 'torra media clara', 'media clara', 'clara media']],
  ['Medium-dark', ['medium-dark', 'medium dark', 'torra media escura', 'media escura']],
  ['Light', ['light roast', 'light', 'torra clara', 'clara']],
  ['Medium', ['medium roast', 'medium', 'torra media', 'media']],
  ['Dark', ['dark roast', 'dark', 'torra escura', 'escura']],
  ['Omni', ['omni roast', 'omni']]
];

// Labels a bag prints beside a value, in either language. Matched at the
// start of a line, so "Processo: Natural" and "Altitude 1.200m" both read.
var FIELD_LABELS = [
  ['altitude', ['altitude media', 'altitude', 'elevation', 'elevacao', 'msnm', 'masl']],
  ['process', ['processamento', 'processo', 'process', 'preparo', 'metodo']],
  ['varietal', ['variedades', 'variedade', 'varietals', 'varietal', 'variety', 'cultivares', 'cultivar']],
  ['roast', ['nivel de torra', 'perfil de torra', 'torra', 'roast level', 'roast']],
  ['origin', ['origem', 'origin', 'regiao', 'region', 'terroir', 'municipio', 'cidade']],
  // Deliberately not 'fazenda' / 'sitio' / 'farm': on Brazilian bags those
  // open the coffee's own name far more often than they label a producer
  // ("Fazenda Samambaia", "Sítio Palmito"). Treating them as labels both
  // stole the name and filed a truncated value under Origin.
  ['producer', ['produtor', 'producer']],
  // Recognised so they terminate a neighbouring value and never pose as a
  // coffee name, but mapped to nothing — the app has no field for them.
  ['skip', ['metodos indicados', 'metodo indicado', 'pontuacao', 'score', 'finalizacao', 'finalizaco', 'safra', 'secagem',
    'peneira', 'torrefacao', 'validade', 'lote/torrado em', 'lote', 'peso liquido',
    'peso', 'conteudo', 'moagem', 'embalado em']],
  ['notes', ['perfil sensorial', 'perfil aromatico', 'notas sensoriais', 'sensorial',
    'notas de degustacao', 'notas', 'tasting notes', 'sensory', 'descritores',
    'sabor', 'aroma', 'notes']]
];

// Words that look like a headline on a bag but are never the coffee's name.
var NOT_A_NAME = ['cafe especial', 'especial', 'specialty coffee', 'specialty', 'arabica', '100% arabica',
  'cafe arabica', 'torrado e moido', 'torrado', 'moido', 'graos', 'grao', 'whole bean', 'beans',
  'single origin', 'microlote', 'micro lote', 'net wt', 'peso liquido', 'cafe', 'coffee', 'blend',
  'organico', 'organic', 'premium', 'gourmet', 'produto do brasil', 'brasil', 'brazil',
  // Seen on the Sabino bag: a roaster's suffix line, and the packaging
  // boilerplate that surrounds the weight and dates.
  'coffee co', 'coffee co.', 'roasters', 'roastery', 'torrefacao',
  'cafe torrado em graos', 'torrado em graos', 'em graos', 'em grao', 'validade', 'lote',
  'lote/torrado em', 'peso', 'net weight', 'conteudo'];

function fmtMeters(n) {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/* Altitudes print as "1.200m", "1,200 masl", "1100-1300 m" and every
   variant between. Pull the numbers, undo whichever thousands separator
   was used, and keep only values that are plausible for coffee. */
function altNum(s) {
  var n = parseInt(String(s).replace(/[.,]/g, ''), 10);
  return isNaN(n) ? 0 : n;
}
function altPlausible(n) { return n >= 200 && n <= 3000; }

/* An altitude is always three or four digits followed by a unit —
   "metros", "meters", or "m". Spelling it out is what the alternation
   below is for: the bare "m" needs a word boundary after it, so without
   the long forms listed first, "1200 meters" matched nothing at all. */
var ALT_UNIT = '(?:metros|metres|meters|msnm|masl|m\\.a\\.s\\.l|mts\\b|mt\\b|m\\b|m\\.)';

function parseAltitude(text) {
  var num = '(\\d{1,2}[.,]?\\d{3}|\\d{3,4})';
  var re = new RegExp(num + '\\s*(?:metros|metres|meters|m)?\\s*(?:a|à|-|–|—|to|até|ate)\\s*' +
    num + '\\s*' + ALT_UNIT, 'i');
  var one = new RegExp('(\\d{1,2}[.,]\\d{3}|\\d{3,4})\\s*' + ALT_UNIT, 'i');

  var m = text.match(re);
  if (m) {
    var lo = altNum(m[1]), hi = altNum(m[2]);
    if (altPlausible(lo) && altPlausible(hi) && hi >= lo) return fmtMeters(lo) + '–' + fmtMeters(hi) + ' m';
  }
  m = text.match(one);
  if (m) {
    var v = altNum(m[1]);
    if (altPlausible(v)) return fmtMeters(v) + ' m';
  }
  return '';
}

/* Used only on a line already known to be an altitude, where the unit is
   often left off ("Altitude: 1.100 a 1.300") or lost to OCR. Bare numbers
   can be trusted here precisely because the label vouched for them. */
function parseAltitudeLoose(text) {
  var strict = parseAltitude(text);
  if (strict) return strict;
  var nums = String(text).match(/\d{1,2}[.,]\d{3}|\d{3,4}/g) || [];
  var vals = [];
  nums.forEach(function (raw) {
    var n = altNum(raw);
    if (altPlausible(n) && vals.indexOf(n) === -1) vals.push(n);
  });
  if (!vals.length) return '';
  vals.sort(function (a, b) { return a - b; });
  if (vals.length === 1) return fmtMeters(vals[0]) + ' m';
  return fmtMeters(vals[0]) + '–' + fmtMeters(vals[vals.length - 1]) + ' m';
}

// Whole-word match. Without the boundaries "media" fires inside
// "imediatamente" and "natural" inside "naturalmente".
function termRe(term) {
  return new RegExp('(^|[^a-z0-9])' + term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '([^a-z0-9]|$)');
}

function matchTerms(hay, table) {
  for (var i = 0; i < table.length; i++) {
    var spellings = table[i][1];
    for (var j = 0; j < spellings.length; j++) {
      if (termRe(spellings[j]).test(hay)) return table[i][0];
    }
  }
  return '';
}

var VARIETAL_TABLE = VARIETAL_TERMS.map(function (v) { return [v, [scanNorm(v)]]; });

/* "São João Del Rei - MG" is a place, not a coffee. Recognising the
   city-state form keeps it out of the name and puts it where it belongs:
   on this bag it was the tallest line left, so it became the name. */
var BR_STATES = 'AC|AL|AP|AM|BA|CE|DF|ES|GO|MA|MT|MS|MG|PA|PB|PR|PE|PI|RJ|RN|RS|RO|RR|SC|SP|SE|TO';
var PLACE_RE = new RegExp('\\s[-–—/]\\s*(' + BR_STATES + ')\\s*$', 'i');
function looksLikePlace(line) { return PLACE_RE.test(String(line).trim()); }

/* The growing regions, few enough to name. Both OCR passes often read the
   origin differently — one cleanly, one as nonsense ("Cerrado Mineiro" vs
   "cCerodo Míteio") — and neither carries the debris a noise count could
   separate. Recognising the actual region is what tells them apart. */
var REGION_TERMS = ['cerrado mineiro', 'sul de minas', 'mantiqueira de minas', 'matas de minas',
  'campo das vertentes', 'chapada diamantina', 'alta mogiana', 'mogiana', 'oeste da bahia',
  'montanhas do espirito santo', 'caparao', 'jequitinhonha', 'chapada de minas',
  'alto paranaiba', 'zona da mata', 'norte pioneiro do parana'];
// Deliberately absent: "Serra da Canastra", "Guji", "Yirgacheffe", "Huila".
// They are genuine regions, but on a bag they are usually part of the
// coffee's own name — and two of them are coffee names in this library, so
// listing them made the origin swallow the name.

function regionScore(text) {
  var hit = regionMatch(text);
  // A fuzzy hit still counts, just for less than a clean one.
  return hit ? hit.term.length * (hit.exact ? 1 : 0.7) : 0;
}

/* Finds a growing region in a string, allowing for OCR damage: "Motos de
   Minos" is "Matas de Minas" with three characters knocked out. The region
   list is short and the names are long and distinctive, so a near miss is
   safe to trust — unlike varietals, where Catuaí and Catucaí are one
   character apart and a fuzzy match could silently swap one for the other. */
function regionMatch(text) {
  var origWords = String(text).split(/\s+/);
  var normWords = origWords.map(function (w) { return scanNorm(w); });
  for (var t = 0; t < REGION_TERMS.length; t++) {
    var term = REGION_TERMS[t], parts = term.split(' '), span = parts.length;
    var budget = term.length >= 12 ? 3 : (term.length >= 8 ? 2 : 0);
    for (var i = 0; i + span <= normWords.length; i++) {
      var joined = normWords.slice(i, i + span).join(' ');
      if (joined === term) return { term: term, exact: true, at: i, span: span, words: origWords };
      if (budget && editDistance(joined, term) <= budget) {
        return { term: term, exact: false, at: i, span: span, words: origWords };
      }
    }
  }
  return null;
}

/* Bags routinely print the height and the town on one line — "1250M |
   Carmo De Minas - MG". Lift the height out so the origin is just a place. */
function stripAltitude(text) {
  var span = findAltitudeSpan(text);
  if (!span) return text;
  return (text.slice(0, span.start) + ' ' + text.slice(span.end))
    .replace(/\|/g, ' ').replace(/\s+/g, ' ').trim();
}

function titleCaseRegion(term) {
  var small = { de: 1, do: 1, da: 1, das: 1, dos: 1, e: 1 };
  return term.split(' ').map(function (w, i) {
    if (i && small[w]) return w;
    return w.charAt(0).toUpperCase() + w.slice(1);
  }).join(' ');
}

/* Restores the real spelling of a mangled region while leaving the rest of
   the line alone, so "Motos de Minos - MG" becomes "Matas de Minas - MG".
   Only rewrites what OCR got wrong: an exact match is returned untouched,
   which keeps a bag's own capitalisation intact. */
function correctRegion(text) {
  var hit = regionMatch(text);
  if (!hit || hit.exact) return text;
  return hit.words.slice(0, hit.at)
    .concat([titleCaseRegion(hit.term)])
    .concat(hit.words.slice(hit.at + hit.span))
    .join(' ');
}

/* Tasting notes are recognisable by what they are made of, which matters
   because their label is often mangled ("Notas Sencoriais") and the
   two-column panel puts the value nowhere near it. */
var FLAVOUR_TERMS = ['chocolate', 'cacau', 'caramelo', 'caramelizad', 'melado', 'mel', 'panela',
  'avela', 'amendoa', 'amendoim', 'castanha', 'noz', 'nozes', 'baunilha', 'especiaria',
  'rapadura', 'melaco', 'melado', 'nibs', 'pistache', 'tamarindo', 'cupuacu', 'jabuticaba',
  'maracuja', 'goiaba', 'caju', 'acerola', 'graviola', 'pitanga', 'ameixa', 'figo',
  'toranja', 'bergamota', 'lichia', 'melancia', 'coco', 'amora', 'cereja', 'pera',
  'jaca', 'caja', 'manga', 'frutas vermelhas', 'fermentado', 'exotico', 'tropical',
  'frutas', 'frutado', 'fruta', 'citrico', 'citrica', 'laranja', 'limao', 'tangerina', 'abacaxi',
  'maca', 'pessego', 'damasco', 'uva', 'morango', 'framboesa', 'banana', 'mamao', 'manga',
  'floral', 'jasmim', 'flores', 'acucar', 'doce', 'cremoso', 'encorpado',
  'licoroso', 'vinhoso', 'docura', 'sedoso', 'aveludado', 'suave', 'equilibrado',
  'acidez', 'corpo', 'persistente', 'refrescante',
  'chocolate milk', 'caramel', 'hazelnut', 'almond', 'walnut', 'vanilla', 'cocoa',
  'citrus', 'berry', 'stone fruit', 'jasmine', 'honey', 'nutty', 'toffee', 'praline'];

/* How much debris a line carries. OCR damage shows up as characters that
   never belong in prose — pipes, stray colons, underscores — so counting
   them separates a clean reading from a mangled one far better than length
   does. */
function noiseCount(line) {
  var m = String(line).match(/[^A-Za-zÀ-ɏ0-9 ,.'\-&\/]/g);
  return m ? m.length : 0;
}

// Strip leading/trailing punctuation and stray single letters left behind
// by a neighbouring column bleeding into the line.
function trimEdges(s) {
  return String(s)
    .replace(/^[^A-Za-zÀ-ɏ0-9]+/, '')
    .replace(/[^A-Za-zÀ-ɏ0-9)]+$/, '')
    .trim();
}

function flavourHits(line) {
  var n = scanNorm(line), hits = 0;
  for (var i = 0; i < FLAVOUR_TERMS.length; i++) {
    if (n.indexOf(FLAVOUR_TERMS[i]) !== -1) hits++;
  }
  return hits;
}

/* OCR glues the list's final conjunction onto the word after it, so
   "E CARAMELO" arrives as "ECARAMELO". Only split when what follows the E
   is itself a flavour, which leaves words that merely start with E —
   "ESPECIARIAS" — alone. */
function splitGluedE(frag) {
  var n = scanNorm(frag);
  if (n.length > 2 && n.charAt(0) === 'e' && n.charAt(1) !== ' ') {
    var rest = n.slice(1);
    for (var i = 0; i < FLAVOUR_TERMS.length; i++) {
      if (rest.indexOf(FLAVOUR_TERMS[i]) === 0) return frag.charAt(0) + ' ' + frag.slice(1);
    }
  }
  return frag;
}

/* Puts note fragments back in order. The two passes often disagree about
   which came first, but Portuguese settles it: the "e ..." clause ends the
   list, wherever OCR happened to report it. */
/* A lone letter with punctuation in front of the list is OCR debris, not a
   note. Real notes never open on a single letter, and requiring the
   punctuation keeps "Amêndoas…" and "LARANJA,…" intact. */
function cleanNoteText(f) {
  return String(f).replace(/^[A-Za-zÀ-ɏ]\s*[,.;:]\s+/, '').trim();
}

function assembleNotes(frags) {
  var head = [], tail = [];
  frags.forEach(function (f) {
    f = cleanNoteText(splitGluedE(String(f).trim()));
    if (!f || !flavourHits(f)) return;
    if (/^e\s/.test(scanNorm(f))) tail.push(f); else head.push(f);
  });
  // Rejoin with the separator the bag itself uses, unless the piece
  // already ends in one or the next begins with the conjunction that
  // closes a Portuguese list — "…limão Licoroso" should read
  // "…limão | Licoroso", but "…Cerrado E Caramelo" is already right.
  var out = '';
  head.concat(tail).forEach(function (f) {
    if (!out) { out = f; return; }
    var joinWith = ' ';
    if (!/[,&|;]$/.test(out) && !/^(e|and)\s/.test(scanNorm(f))) {
      joinWith = out.indexOf('|') !== -1 ? ' | ' : ', ';
    }
    out += joinWith + f;
  });
  return trimEdges(out.replace(/\s+/g, ' '));
}

function looksLikeNotes(line) {
  var n = scanNorm(line);
  if (n.length < 12) return false;
  // A list, not a single word: notes are enumerated.
  if (n.indexOf(',') === -1 && n.indexOf('|') === -1 && n.indexOf(';') === -1 &&
      n.indexOf(' e ') === -1 && n.indexOf(' and ') === -1) return false;
  var hits = 0;
  for (var i = 0; i < FLAVOUR_TERMS.length; i++) {
    if (n.indexOf(FLAVOUR_TERMS[i]) !== -1) hits++;
  }
  if (!hits) return false;
  // One flavour word joined by "e" is not a tasting note — it is half the
  // coffee names in this library ("Flor de Cacau", "Salada de Frutas",
  // "Bala de Caramelo"). Demand either several flavours or a real list.
  return hits >= 2 || n.indexOf(',') !== -1;
}

/* True when the "value" sliced off a label is really just the rest of the
   label. "Notas Sencoriais:" matched on the short synonym "notas", which
   left "Sencoriais:" looking like a value — words with no digits, ending
   in the punctuation that terminates a label. */
function looksLikeLabelTail(val) {
  return /^[^0-9]{0,24}[:;]\s*$/.test(String(val).trim());
}

/* Deaccented and lowercased but NOT whitespace-collapsed, so offsets into
   the result still line up with the original string and a value can be
   sliced out of it. */
function normKeepLen(s) { return deaccent(s).toLowerCase(); }

/* Every label on one line, in order. Matching anywhere rather than only at
   the start matters because OCR regularly runs a two-column spec panel
   together — "Processo Natural Variedade Catuai" is one line, and anchoring
   at position 0 threw away everything after the first label. */
function labelHits(line) {
  var flat = normKeepLen(line);
  var hits = [];
  FIELD_LABELS.forEach(function (entry) {
    entry[1].forEach(function (syn) {
      var from = 0, at;
      while ((at = flat.indexOf(syn, from)) !== -1) {
        // Right boundary as well as left: without it "torra" matches the
        // start of "torrado em grãos" and invents a roast label.
        if (/[a-z]/.test(flat.charAt(at + syn.length))) { from = at + syn.length; continue; }
        // Must start on a word boundary, or "notas" matches inside a word.
        if (at === 0 || !/[a-z0-9]/.test(flat.charAt(at - 1))) {
          hits.push({ field: entry[0], label: syn, start: at, end: at + syn.length });
        }
        from = at + syn.length;
      }
    });
  });
  // Nothing matched exactly, so allow for OCR having damaged the label.
  if (!hits.length) hits = fuzzyLabelHits(flat);

  hits.sort(function (a, b) { return a.start - b.start || b.end - a.end; });
  // Drop any hit sitting inside an earlier, longer one ("notas" within
  // "notas sensoriais").
  var out = [];
  hits.forEach(function (h) {
    var last = out[out.length - 1];
    if (last && h.start < last.end) return;
    out.push(h);
  });
  return out;
}

function editDistance(a, b) {
  var m = a.length, n = b.length, prev = [], cur = [], i, j;
  if (Math.abs(m - n) > 2) return 99;
  for (j = 0; j <= n; j++) prev[j] = j;
  for (i = 1; i <= m; i++) {
    cur[0] = i;
    for (j = 1; j <= n; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1,
        prev[j - 1] + (a.charAt(i - 1) === b.charAt(j - 1) ? 0 : 1));
    }
    for (j = 0; j <= n; j++) prev[j] = cur[j];
  }
  return prev[n];
}

/* Damage to a label is relentless and almost always a single character:
   "Região" arrives as "Regiõo", "Processo" as "Trocesso", "Sensoriais" as
   "Sencoriais". Enumerating those misspellings is hopeless; allowing one
   slip is not. Only used when nothing matched exactly, and only on labels
   long enough that a near-miss means something. */
function fuzzyLabelHits(flat) {
  var words = [], re = /[^\s]+/g, m;
  while ((m = re.exec(flat)) !== null) {
    words.push({ text: m[0].replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, ''), start: m.index, end: m.index + m[0].length });
  }
  var hits = [];
  FIELD_LABELS.forEach(function (entry) {
    entry[1].forEach(function (syn) {
      var budget = fuzzyBudget(syn.length);
      if (!budget) return;
      var span = syn.split(' ').length;
      for (var i = 0; i + span <= words.length; i++) {
        var text = [], k;
        for (k = 0; k < span; k++) text.push(words[i + k].text);
        var joined = text.join(' ');
        if (!joined) continue;
        if (editDistance(joined, syn) <= budget) {
          hits.push({ field: entry[0], label: syn, start: words[i].start, end: words[i + span - 1].end });
          return; // one fuzzy hit per synonym is plenty
        }
      }
    });
  });
  return hits;
}

function fuzzyBudget(len) {
  if (len < 6) return 0;
  return len >= 9 ? 2 : 1;
}

function labelAt(line) {
  var hits = labelHits(line);
  return hits.length ? hits[0] : null;
}

// Where a vocabulary term sits inside a string, so it can be lifted out.
/* "Média" and "Medium" are a roast level — and just as often the acidity,
   body or sweetness printed beside it ("Acidez: Média", "Body: Medium"),
   or a word inside the altitude ("Altitude média 1000m"). A term right
   after one of those labels describes that attribute, not the roast. */
var OTHER_ATTRIBUTES = /(acidez|acidity|corpo|body|docura|sweetness|amargor|bitterness|intensidade|intensity|finalizacao|aftertaste|finish|altitude|elevation|elevacao)\W*$/;
function describesOtherAttribute(flat, at) {
  return OTHER_ATTRIBUTES.test(flat.slice(Math.max(0, at - 24), at));
}

// skip(flat, at), when given, can turn down a match by what comes before
// it — the search then carries on along the line.
function findTermSpan(text, table, skip) {
  var flat = normKeepLen(text);
  for (var i = 0; i < table.length; i++) {
    var spellings = table[i][1];
    for (var j = 0; j < spellings.length; j++) {
      var t = spellings[j], at = flat.indexOf(t);
      while (at !== -1) {
        var okL = at === 0 || !/[a-z0-9]/.test(flat.charAt(at - 1));
        var okR = !/[a-z0-9]/.test(flat.charAt(at + t.length));
        if (okL && okR && !(skip && skip(flat, at))) return { start: at, end: at + t.length, value: table[i][0] };
        at = flat.indexOf(t, at + 1);
      }
    }
  }
  return null;
}

function findAltitudeSpan(text) {
  var re = new RegExp('(\\d{1,2}[.,]?\\d{3}|\\d{3,4})\\s*' + ALT_UNIT, 'i');
  var m = re.exec(text);
  if (!m) return null;
  var v = parseAltitude(m[0]);
  return v ? { start: m.index, end: m.index + m[0].length, value: v } : null;
}

/* A very common bag layout stacks a row of labels above a row of values:

     variedade torra          região altitude
     CATUCAI 24/137 MEDIA     MANTIQUEIRA DE MINAS  1150M

   Splitting that row by position is guesswork, but the tight vocabularies
   make it unnecessary: lift out the parts that can be identified — the
   altitude, the roast, the process — and whatever text is left belongs to
   the label that has no vocabulary to check against. Here "MEDIA" and
   "1150M" are claimed, leaving exactly "CATUCAI 24/137" and "MANTIQUEIRA
   DE MINAS" for variedade and região. */
function distributeRow(hits, valueLine) {
  var text = valueLine, out = {};
  // Nothing to divide: one label owns the whole line, and lifting out only
  // the part a vocabulary recognised would truncate it — "FERMENTAÇÃO
  // ANAERÓBICA 72H" would lose its 72H.
  if (hits.length === 1) { out[0] = valueLine.replace(/\s+/g, ' ').trim(); return out; }
  [['altitude', findAltitudeSpan],
   ['roast', function (line) { return findTermSpan(line, ROAST_TERMS); }],
   ['process', function (line) { return findTermSpan(line, PROCESS_TERMS); }]
  ].forEach(function (ex) {
    var idx = -1;
    hits.forEach(function (h, i) { if (h.field === ex[0] && out[i] === undefined) idx = i; });
    if (idx === -1) return;
    var span = ex[1](text);
    if (!span) return;
    out[idx] = trimEdges(text.slice(span.start, span.end));
    text = text.slice(0, span.start) + ' ' + text.slice(span.end);
  });
  // Everything unclaimed goes to the first label still waiting for a value.
  var leftover = text.replace(/\s+/g, ' ').trim();
  hits.forEach(function (h, i) {
    if (out[i] === undefined && leftover) { out[i] = leftover; leftover = ''; }
  });
  return out;
}

/* Tesseract hands back per-word bounding boxes, which is the only real
   signal available for "which line is the coffee's name": on a bag, the
   name is set biggest. Returns lines sorted by cap height, tallest first. */
function linesByHeight(data) {
  var out = [];
  var lines = (data && data.lines) || [];
  lines.forEach(function (ln, i) {
    var text = (ln.text || '').trim();
    if (!text) return;
    var h = 0;
    if (ln.bbox) h = ln.bbox.y1 - ln.bbox.y0;
    out.push({ text: text, h: h, conf: ln.confidence || 0, at: i });
  });
  out.sort(function (a, b) { return b.h - a.h; });
  return out;
}

function isBareVocabularyValue(n) {
  var tables = [PROCESS_TERMS, ROAST_TERMS], i, j;
  for (i = 0; i < tables.length; i++) {
    for (j = 0; j < tables[i].length; j++) {
      if (tables[i][j][1].indexOf(n) !== -1) return true;
    }
  }
  return REGION_TERMS.indexOf(n) !== -1;
}

function looksLikeName(line) {
  var n = scanNorm(line);
  if (n.length < 3 || n.length > 44) return false;
  if (!/[a-z]/.test(n)) return false;               // pure numbers / weights
  if (/\d+\s*(g|kg|gr|ml)\b/.test(n)) return false; // "250 g"
  if (NOT_A_NAME.indexOf(n) !== -1) return false;
  // Marketing taglines set as large as a name: "Café direto do produtor",
  // "Direto da fazenda".
  if (/\bdireto d[oa]\b|\bdirect from\b|\bfarm to cup\b/.test(n)) return false;
  // OCR debris set large: "caré —, (BA Moo". A real name can carry one
  // odd character, not a scatter of them.
  if (noiseCount(line) >= 2 && noiseCount(line) / n.length > 0.08) return false;
  // Exact match only: "Natural" and "Campo das Vertentes" are answers to
  // other fields, while a coffee genuinely called "Água Clara" survives.
  if (isBareVocabularyValue(n)) return false;
  if (looksLikePlace(line)) return false;   // "São João Del Rei - MG"
  if (looksLikeNotes(line)) return false;   // the tasting-note list
  if (/\d{2}\/\d{2}\/\d{2,4}/.test(n)) return false; // roast / best-before dates
  // Only a label that *opens* the line disqualifies it. Rejecting any line
  // that merely contains a label word would throw away real names — plenty
  // of coffees are called something like "Notas de Cacau".
  var hits = labelHits(line);
  if (hits.length && hits[0].start === 0) return false;
  return true;
}

/* Turns OCR output into proposed field values. Each result carries a short
   `why` so the review sheet can say where the guess came from — a guess you
   can't audit is worse than no guess. */
function parseLabel(data) {
  var raw = (data && data.text) || '';
  var lines = raw.split(/\r?\n/).map(function (l) { return l.trim(); }).filter(Boolean);
  var hay = scanNorm(raw);
  var found = {};
  var why = {};

  function put(field, value, reason) {
    value = String(value || '').trim().replace(/\s+/g, ' ');
    if (!value) return;
    // Origin is the one field the two OCR passes routinely disagree on,
    // and first-wins picks the garbled one as often as the good one. Gather
    // every candidate and settle it once, on evidence, further down.
    if (field === 'origin') {
      value = trimEdges(stripAltitude(value));
      if (!value) return;
      if (originCands.indexOf(value) === -1) { originCands.push(value); originWhy[value] = reason; }
      return;
    }
    if (found[field]) return;
    found[field] = value;
    why[field] = reason;
  }
  var originCands = [], originWhy = {};

  /* Settle origin: a named region beats a town-and-state, which beats bare
     text; cleaner beats noisier; longer breaks the tie. */
  function resolveOrigin() {
    var best = null, bestScore = -Infinity;
    originCands.forEach(function (c) {
      // Origins are a few words — a town and state, a region. A sentence
      // that merely mentions a region is the bag's story, not its origin,
      // however clean: past five words each extra one counts against it.
      // And the more of the line the region itself fills, the likelier it
      // is the heading rather than debris around it: "CAPARAÓ" beats
      // "E CAPARAÓ RAN AI".
      var words = c.split(/\s+/).length, region = regionScore(c);
      var share = region ? Math.min(1, region / scanNorm(c).length) : 0;
      var score = (looksLikePlace(c) ? 500 : 0) + region * 10
        - noiseCount(c) * 2 - (/\d/.test(c) ? 40 : 0) + c.length * 0.1
        - Math.max(0, words - 5) * 30 + share * 40;
      if (score > bestScore) { bestScore = score; best = c; }
    });
    if (best) { found.origin = correctRegion(trimEdges(best)); why.origin = originWhy[best]; }
  }

  // Raw text that tier 1 turned into a value. Tracked separately from the
  // values themselves because a vocabulary rewrites what it matched:
  // "FERMENTAÇÃO ANAERÓBICA 72H" becomes "Anaerobic", and without the
  // original recorded here that line stays free to be picked as the name.
  var consumed = [];
  function consume(text) {
    var n = scanNorm(text);
    if (n && consumed.indexOf(n) === -1) consumed.push(n);
  }

  // Notes routinely wrap. Keep pulling in following lines while the text so
  // far ends mid-list, which is precise enough not to swallow the next
  // section: "LARANJA, FRUTAS AMARELAS," continues, "…& ESPECIARIAS" stops.
  function withContinuation(val, from) {
    var frags = [val], added = 0;
    for (var j = from + 1; j < lines.length && added < 3; j++) {
      var nxt = lines[j].trim();
      if (!nxt || labelHits(nxt).length) break;
      // Continue either when the text so far stops mid-list, or when the
      // next line is plainly more flavours — OCR splits notes both ways
      // ("LARANJA, FRUTAS AMARELAS," / "ECARAMELO" then "MARACUJÁ DO CERRADO").
      var midList = /[,&]$|\se$/.test(frags[frags.length - 1].trim());
      if (!midList && !flavourHits(nxt)) break;
      frags.push(nxt);
      consume(nxt);
      added++;
    }
    return assembleNotes(frags);
  }

  function assign(field, val, reason, srcLine) {
    if (!val) return;
    if (field === 'skip') return;
    // Only text that is actually accepted counts as consumed. Marking it
    // up front meant a value the vocabulary went on to reject still burned
    // the line, and it could no longer be offered as the coffee's name.
    function take() {
      consume(val);
      if (srcLine) consume(srcLine);
    }
    // Where a field has a vocabulary, the labelled text has to produce a
    // known term to be believed. A label says where to look; only the
    // vocabulary says whether what's there is valid. "Torra: CAE 5" is
    // exactly the case — labelled, confident, and pure OCR noise, while
    // the real "Média" sat elsewhere in the text waiting for tier 2.
    // The vocabulary decides whether this is a real process or roast; it
    // does not decide how to say it. "Média" is stored as "Média" and
    // "Cereja descascado" as "Cereja descascado" — the label's own words,
    // not an English translation of them.
    if (field === 'process') {
      if (matchTerms(scanNorm(val), PROCESS_TERMS)) { take(); put('process', trimEdges(val), reason); }
      return;
    }
    if (field === 'roast') {
      if (matchTerms(scanNorm(val), ROAST_TERMS)) { take(); put('roast', trimEdges(val), reason); }
      return;
    }
    // A label already vouches that this is a tasting note, so one flavour
    // word is enough here — the stricter test is for finding notes with no
    // label at all.
    if (field === 'notes') {
      if (flavourHits(val)) { take(); put('notes', trimEdges(cleanNoteText(val)), reason); }
      return;
    }
    if (field === 'altitude') {
      var av = parseAltitudeLoose(val);
      if (av) { take(); put('altitude', av, reason); }
      return;
    }
    take();
    if (field === 'producer') put('origin', trimEdges(val), reason);
    else put(field, trimEdges(val), reason);
  }

  /* Some bags set labels in one column and values in another, and OCR
     reports that as every label, then every value. Pairing them off in
     order fails as soon as anything sits between the two runs — on one bag
     the producer's name did, which would have filed him as the variety.

     A label with a vocabulary can prove which value is its own, so one
     confident match anchors the rest: "Perfil de Torra" finds "Média
     Clara", and the offset that took carries "Variedade" to "Caparaó
     Amarelo" beside it. Without such an anchor nothing is assigned, since
     a guess here is worse than leaving the field for the review sheet. */
  function assignBlock(labelHitsList, values) {
    var anchor = -1, anchorVal = -1;
    labelHitsList.forEach(function (hit, p) {
      if (anchor !== -1) return;
      var table = hit.field === 'roast' ? ROAST_TERMS : (hit.field === 'process' ? PROCESS_TERMS : null);
      for (var v = 0; v < values.length; v++) {
        var ok = table ? matchTerms(scanNorm(values[v].text), table)
                       : (hit.field === 'altitude' ? parseAltitudeLoose(values[v].text) : '');
        if (ok) { anchor = p; anchorVal = v; return; }
      }
    });
    if (anchor === -1) return false;
    var offset = anchorVal - anchor;
    if (offset < 0) return false;
    var used = false;
    labelHitsList.forEach(function (hit, p) {
      var v = values[p + offset];
      if (!v) return;
      assign(hit.field, v.text, 'labelled “' + hit.label + '” in the column above', v.text);
      used = true;
    });
    return used;
  }

  var handledLine = {};

  // Tier 1 — labelled lines. Most reliable, so it runs first and wins.
  lines.forEach(function (line, i) {
    if (handledLine[i]) return;
    var hits = labelHits(line);
    if (!hits.length) return;

    var inline = hits.map(function (hit, k) {
      var stop = (k + 1 < hits.length) ? hits[k + 1].start : line.length;
      var val = line.slice(hit.end, stop).replace(/^\s*[:；;：\-–—]?\s*/, '').trim();
      // OCR mangles label wording constantly, so a short synonym can match
      // half of a longer label and leave the rest looking like a value.
      if (looksLikeLabelTail(val)) return '';
      // Punctuation debris is not a value. Treating it as one also stopped
      // the label reaching down to the real value on the next line.
      if (!/[A-Za-zÀ-ɏ0-9]/.test(val)) return '';
      return val;
    });

    var anyInline = inline.some(function (v) { return !!v; });
    var next = (lines[i + 1] || '').trim();
    var nextIsValues = next && !labelHits(next).length;

    // A run of bare labels one per line, followed by a run of values.
    if (!anyInline && hits.length === 1 && next && labelHits(next).length) {
      var block = [hits[0]], k = i + 1;
      for (; k < lines.length; k++) {
        var h = labelHits(lines[k]);
        if (h.length !== 1) break;
        var inlineVal = lines[k].slice(h[0].end).replace(/^\s*[:；;：\-–—]?\s*/, '').trim();
        if (inlineVal) break;
        block.push(h[0]);
      }
      if (block.length >= 2) {
        var vals = [];
        for (; k < lines.length && vals.length < block.length + 4; k++) {
          if (labelHits(lines[k]).length) break;
          vals.push({ text: lines[k], at: k });
        }
        if (vals.length && assignBlock(block, vals)) {
          for (var b = 0; b < block.length; b++) handledLine[i + b] = true;
          return;
        }
      }
    }

    // A whole row of labels with nothing beside them means the values are
    // on the row below — pair them up rather than letting only the last
    // label reach down for the lot.
    if (!anyInline && nextIsValues) {
      var share = distributeRow(hits, next);
      hits.forEach(function (hit, k) {
        if (share[k] === undefined) return;
        var v = (hit.field === 'notes') ? withContinuation(share[k], i + 1) : share[k];
        assign(hit.field, v, 'labelled “' + hit.label + '” on the line above', next);
      });
      return;
    }

    hits.forEach(function (hit, k) {
      var val = inline[k];
      if (!val && k === hits.length - 1 && nextIsValues) val = next;
      if (!val) return;
      if (hit.field === 'notes') val = withContinuation(val, val === next ? i + 1 : i);
      assign(hit.field, val, 'from the “' + hit.label + '” line', line);
    });
  });

  // Tier 2 — vocabulary and pattern matching over everything else.
  if (!found.altitude) {
    for (var ai = 0; ai < lines.length; ai++) {
      var alt = parseAltitude(lines[ai]);
      if (alt) {
        put('altitude', alt, 'a height in metres appears on the label');
        consume(lines[ai]);
        break;
      }
    }
  }
  /* Unlabelled fields are found by looking for a known term line by line,
     rather than across the whole text at once, so the words the bag printed
     can be lifted out and kept. Matching tells us the value is real; it is
     not licence to reword it. */
  function findByVocabulary(field, table, reason, skip) {
    if (found[field]) return;
    for (var li = 0; li < lines.length; li++) {
      var span = findTermSpan(lines[li], table, skip);
      if (!span) continue;
      put(field, trimEdges(lines[li].slice(span.start, span.end)), reason);
      return;
    }
  }
  findByVocabulary('process', PROCESS_TERMS, 'the label mentions this process');
  findByVocabulary('varietal', VARIETAL_TABLE, 'a recognised variety name on the label');
  findByVocabulary('roast', ROAST_TERMS, 'the label mentions this roast level', describesOtherAttribute);
  for (var pi = 0; pi < lines.length; pi++) {
    // Skip anything tier 1 already carved up, or the un-split row comes
    // back and beats the clean half taken out of it.
    if (consumed.indexOf(scanNorm(lines[pi])) !== -1) continue;
    if (looksLikePlace(lines[pi])) put('origin', lines[pi], 'reads as a town and state');
    else if (regionScore(lines[pi]) && !labelHits(lines[pi]).length) {
      put('origin', lines[pi], 'names a known growing region');
    }
  }
  if (!found.notes) {
    // Both layout passes usually see the notes, one cleanly and one full of
    // debris ("...frutas amare| Eta NENAAS:"). Pick by cleanliness, not by
    // length — the longer copy is often the more damaged one.
    var best = '', bestNoise = Infinity;
    lines.forEach(function (line) {
      if (!looksLikeNotes(line)) return;
      var noise = noiseCount(line);
      if (noise < bestNoise || (noise === bestNoise && line.length > best.length)) {
        best = line; bestNoise = noise;
      }
    });
    if (best) put('notes', trimEdges(cleanNoteText(best)), 'reads as a list of tasting notes');
  }

  // Roaster: match against roasters already in the library first. That is
  // by far the strongest signal available — OCR rarely reads a logo well,
  // but it usually gets enough characters for an existing name to match.
  var roasters = coll('roaster');
  for (var r = 0; r < roasters.length; r++) {
    var rn = scanNorm(roasters[r].name);
    if (rn.length >= 3 && hay.indexOf(rn) !== -1) {
      put('roasterName', roasters[r].name, 'matches a roaster already in your library');
      break;
    }
  }

  // Name: the tallest line that isn't a label, a weight, or boilerplate,
  // and isn't something already claimed by another field. Without the last
  // check the town-and-state line wins on height and becomes the name.
  resolveOrigin();

  var taken = consumed.slice();
  ['roasterName', 'origin', 'notes', 'varietal', 'process', 'roast', 'altitude'].forEach(function (k) {
    if (found[k]) taken.push(scanNorm(found[k]));
  });
  var tall = linesByHeight(data);
  var byPos = {};
  tall.forEach(function (l) { byPos[l.at] = l; });
  for (var t = 0; t < tall.length; t++) {
    // A name is set large. Once the lines left are well under the biggest
    // text on the bag, what remains is body copy and background debris —
    // better no name than one of those.
    if (tall[0].h && tall[t].h < tall[0].h * 0.6) break;
    var cand = trimEdges(tall[t].text.replace(/[|_~"'`]+/g, ''));
    if (!looksLikeName(cand)) continue;
    if (taken.indexOf(scanNorm(cand)) !== -1) continue;
    // Names are often set over two lines ("família" above "carolino").
    // Join the next one when it is the same size and reads as a name too —
    // a real second line matches in height; the next section never does.
    var nxt = byPos[tall[t].at + 1];
    if (nxt && tall[t].h > 0 && nxt.h / tall[t].h >= 0.75) {
      var join = trimEdges(nxt.text.replace(/[|_~"'`]+/g, ''));
      if (join && looksLikeName(join) && taken.indexOf(scanNorm(join)) === -1) {
        cand = cand + ' ' + join;
      }
    }
    // The biggest text is sometimes only part of the name: a bag can set
    // "Roseira" large and "Sítio Roseira" smaller beneath it. Prefer a
    // fuller line that contains the winner — but only a clean one, or
    // "Fazenda Jaguara" gets traded for "Fazenda Jaguara [cana Amarelo hat".
    var nc = scanNorm(cand);
    tall.forEach(function (l) {
      var alt = trimEdges(l.text.replace(/[|_~"'`]+/g, ''));
      if (!alt || scanNorm(alt) === nc) return;
      if (!looksLikeName(alt) || taken.indexOf(scanNorm(alt)) !== -1) return;
      var na = scanNorm(alt);
      if (na.indexOf(nc) === -1 || na.length <= nc.length) return;
      if (na.length > nc.length * 2.5) return;
      if (noiseCount(alt) > noiseCount(cand)) return;
      // What it adds has to be a word. A stray leading character is
      // alphanumeric too, so without this "FAZENDA SERTÃO" loses to
      // "7 FAZENDA SERTÃO".
      var base = nc.split(' ');
      var extra = na.split(' ').filter(function (w) { return base.indexOf(w) === -1; });
      if (!extra.some(function (w) { return w.length >= 2; })) return;
      cand = alt; nc = na;
    });
    put('name', cand, 'the largest text on the label');
    break;
  }

  return { found: found, why: why, raw: raw };
}

/* ---- scan intelligence ----
   Three things that make the reading smarter without sending the photo
   anywhere, each covering a gap in the others:

   Places — every Brazilian municipality with its state (IBGE), plus coffee
   countries and regions. A line naming a real town is an origin, even with
   no "Origem" beside it, and a misread one comes back spelled properly.

   Roaster layouts — a roaster prints the same label on every bag. Once a
   scan is confirmed, where each field sat on that roaster's label is
   remembered, and the next bag from them is read from those spots.

   A small classifier — naive Bayes over the words and letter patterns of
   each field, trained on the coffees already in the library, a set of
   built-in examples, and every scan confirmed since. It fills what the
   rules left empty, second-guesses a doubtful name, and puts the likeliest
   lines first under "Pick text". */

var PLACES = null, placesLoad = null;
function loadPlaces() {
  if (PLACES) return Promise.resolve(PLACES);
  if (placesLoad) return placesLoad;
  placesLoad = fetchModel('ocr/places.txt').then(function (buf) {
    var byName = {}, byUf = {};
    new TextDecoder().decode(buf).split('\n').forEach(function (l) {
      var p = l.split('|');
      if (p.length !== 2) return;
      var k = scanNorm(p[0]);
      (byName[k] = byName[k] || []).push({ name: p[0], uf: p[1] });
      (byUf[p[1]] = byUf[p[1]] || []).push({ name: p[0], key: k });
    });
    PLACES = { byName: byName, byUf: byUf };
    return PLACES;
  });
  placesLoad.catch(function () { placesLoad = null; });
  return placesLoad;
}

// Coffee countries (as either language prints them) and growing regions
// abroad, for bags that aren't Brazilian.
var COFFEE_COUNTRIES = ['etiopia', 'ethiopia', 'colombia', 'quenia', 'kenya', 'ruanda', 'rwanda', 'burundi',
  'guatemala', 'honduras', 'costa rica', 'el salvador', 'nicaragua', 'panama', 'mexico', 'peru', 'bolivia',
  'equador', 'ecuador', 'indonesia', 'sumatra', 'iemen', 'yemen', 'tanzania', 'uganda', 'congo', 'india',
  'papua nova guine', 'papua new guinea', 'jamaica', 'hawaii', 'china', 'vietna', 'vietnam', 'brasil', 'brazil'];
var WORLD_REGIONS = ['yirgacheffe', 'yirgacheffee', 'sidamo', 'sidama', 'guji', 'limu', 'harrar', 'huila', 'narino',
  'cauca', 'tolima', 'antioquia', 'antigua', 'huehuetenango', 'atitlan', 'tarrazu', 'west valley', 'kirinyaga',
  'nyeri', 'kiambu', 'cajamarca', 'cusco', 'chiapas', 'veracruz', 'santa barbara', 'boquete', 'kona'];

/* A line that names a place, as { text, strong }: the place spelled
   properly, and whether it's certain (a town with its state, or a known
   region) rather than a bare town name that could be something else. */
function placeMatch(line) {
  if (!PLACES) return null;
  var raw = String(line || '');
  var lead = labelHits(raw)[0];
  if (lead && lead.start === 0) raw = raw.slice(lead.end).replace(/^\s*[:；;：\-–—]?\s*/, '');
  var n = scanNorm(raw).replace(/[.,;:]+$/, '');
  if (!n) return null;
  // "Carmo de Minas - MG", "Carmo de Minas/MG", "Carmo de Minas, MG"
  var m = n.match(/^(.*?)[\s,\-–—\/]+([a-z]{2})$/);
  if (m && new RegExp('^(' + BR_STATES + ')$', 'i').test(m[2])) {
    var uf = m[2].toUpperCase(), town = m[1].trim(), list = PLACES.byUf[uf] || [];
    var best = null, bestD = Infinity;
    list.forEach(function (p) {
      if (p.key === town) { best = p; bestD = 0; return; }
      if (bestD === 0) return;
      var d = editDistance(town, p.key), budget = p.key.length >= 10 ? 2 : (p.key.length >= 6 ? 1 : 0);
      if (d <= budget && d < bestD) { best = p; bestD = d; }
    });
    if (best) return { text: best.name + ' – ' + uf, strong: true };
  }
  if (regionMatch(n)) return { text: correctRegion(trimEdges(raw)), strong: true };
  if (COFFEE_COUNTRIES.indexOf(n) !== -1 || WORLD_REGIONS.indexOf(n) !== -1) return { text: trimEdges(raw), strong: true };
  // A bare town name: only a whole line, long enough, and not a word a
  // bag uses for anything else ("Natal", "Mel", "Laranja").
  var hits = PLACES.byName[n];
  if (hits && n.length >= 6 && !flavourHits(n) && !matchTerms(n, PROCESS_TERMS) && NOT_A_NAME.indexOf(n) === -1) {
    return { text: hits.length === 1 ? hits[0].name + ' – ' + hits[0].uf : hits[0].name, strong: false };
  }
  return null;
}

function applyPlaces(parsed) {
  if (!PLACES) return;
  var found = parsed.found, why = parsed.why, lines = scanLines(parsed.raw);
  var name = scanNorm(found.name || '');
  var cur = found.origin ? placeMatch(found.origin) : null;
  if (cur && cur.text !== found.origin) {
    found.origin = cur.text;
    why.origin = (why.origin ? why.origin + ' · ' : '') + t('spelling corrected to a known name');
  }
  if (cur && cur.strong) return;
  // No origin, or one that isn't a place: a line naming a real place wins.
  var pick = null;
  lines.forEach(function (l) {
    if (scanNorm(l) === name) return;
    var pm = placeMatch(l);
    if (pm && (!pick || (pm.strong && !pick.strong))) pick = pm;
  });
  if (pick && (pick.strong || !found.origin)) {
    found.origin = pick.text;
    why.origin = t('a recognised place');
  }
}

/* ---- the classifier ---- */
var SCAN_CLASSES = ['name', 'roasterName', 'origin', 'process', 'varietal', 'notes', 'altitude', 'roast', 'other'];

// Built-in examples, so it knows the shapes before it has seen a bag.
var SCAN_SEED = {
  other: ['250 g', '500g', '1 kg', 'peso líquido 250g', 'café especial', 'café torrado em grãos', 'torrado e moído',
    'moagem média', 'grãos', '100% arábica', 'produto do brasil', 'indústria brasileira', '86 pontos', '87,5 pontos SCA',
    'pontuação 85', 'torrado em 10/10/2026', 'validade 12/2027', 'lote 23', 'safra 2025', 'www.cafe.com.br',
    '@torrefacao', 'instagram', 'conserve em local seco', 'após aberto consumir em 30 dias', 'single origin',
    'microlote', 'specialty coffee', 'net wt 250g', 'roasted on', 'best before', 'whole bean', 'secagem em terreiro',
    'peneira 16 acima', 'métodos indicados: coado, prensa', 'filtrado', 'espresso'],
  altitude: ['1.200 m', '1100 msnm', '1.050 metros', '950 - 1.200 m', '1.300m', '1400 masl', '1.150 m de altitude'],
  name: ['Fazenda Sertão', 'Sítio Palmito', 'Fazenda Santa Inês', 'Chácara São José', 'Família Pereira', 'Estância Rocha',
    'Fazenda Ambiental Fortaleza', 'Sítio Recanto', 'Lote Especial Rubi', 'Fazenda Samambaia'],
  notes: ['chocolate ao leite, caramelo e laranja', 'frutas vermelhas, mel e floral', 'notas de chocolate e castanhas',
    'acidez cítrica, corpo aveludado', 'caramelo, rapadura e frutas amarelas', 'jasmim, bergamota e pêssego',
    'cacau, avelã e açúcar mascavo', 'red fruits, chocolate and honey']
};

function scanFeatures(text) {
  var n = scanNorm(text), out = [];
  var words = n.split(/[^a-z0-9%@.]+/).filter(Boolean);
  words.forEach(function (w) { out.push('w:' + w.replace(/\d/g, '0')); });
  var p = ' ' + n.replace(/\d/g, '0') + ' ';
  for (var i = 0; i + 3 <= p.length; i++) out.push('c:' + p.substr(i, 3));
  if (/\d/.test(n)) out.push('s:digit');
  if (/\d[\d.,]*\s*(m|msnm|masl|metros|meters)\b/.test(n)) out.push('s:height');
  if (/\d\s*(g|kg|gramas)\b/.test(n)) out.push('s:weight');
  if (new RegExp('[\\s,\\-–—/](' + BR_STATES + ')$', 'i').test(n)) out.push('s:uf');
  if (/,/.test(n) || /\se\s/.test(n)) out.push('s:list');
  if (/@|www|\.com/.test(n)) out.push('s:web');
  if (/^(fazenda|sitio|chacara|estancia|familia|lote)\b/.test(n)) out.push('s:farm');
  out.push('s:words' + Math.min(5, words.length));
  if (/[A-Za-zÀ-ɏ]/.test(text) && text === text.toUpperCase()) out.push('s:caps');
  if (flavourHits(n)) out.push('s:flavour');
  if (matchTerms(n, PROCESS_TERMS)) out.push('s:process');
  if (matchTerms(n, ROAST_TERMS)) out.push('s:roast');
  if (matchTerms(n, VARIETAL_TABLE)) out.push('s:varietal');
  if (PLACES && placeMatch(text)) out.push('s:place');
  return out;
}

// Text compared by its letters and numbers only: a hyphen read as a dash,
// or a stray comma, doesn't make two readings different.
function looseNorm(s) { return scanNorm(s).replace(/[^a-z0-9]+/g, ' ').trim(); }

function scanLearnStore() {
  if (!state.scanLearn) state.scanLearn = { ex: [], layouts: {} };
  return state.scanLearn;
}

// Trained afresh for each scan — a few hundred short examples, a few ms.
function trainFieldModel() {
  var ex = [];
  function add(field, v, w) { v = String(v || '').trim(); if (v) ex.push([field, v, w || 1]); }
  coll('coffee').forEach(function (c) {
    ['name', 'origin', 'process', 'varietal', 'notes', 'altitude', 'roast'].forEach(function (k) { add(k, c[k]); });
  });
  coll('roaster').forEach(function (r) { add('roasterName', r.name); });
  Object.keys(SCAN_SEED).forEach(function (k) { SCAN_SEED[k].forEach(function (v) { add(k, v); }); });
  PROCESS_TERMS.forEach(function (row) { row[1].forEach(function (v) { add('process', v); }); });
  ROAST_TERMS.forEach(function (row) { row[1].forEach(function (v) { add('roast', v); }); });
  VARIETAL_TERMS.forEach(function (v) { add('varietal', v); });
  REGION_TERMS.forEach(function (v) { add('origin', v); });
  // What was confirmed in earlier scans counts double: it's this person's
  // bags, read by this reader.
  scanLearnStore().ex.forEach(function (e) { add(e[1], e[0], 2); });

  var counts = {}, totals = {}, vocab = {};
  SCAN_CLASSES.forEach(function (c) { counts[c] = {}; totals[c] = 0; });
  ex.forEach(function (e) {
    if (!counts[e[0]]) return;
    scanFeatures(e[1]).forEach(function (f) {
      counts[e[0]][f] = (counts[e[0]][f] || 0) + e[2];
      totals[e[0]] += e[2];
      vocab[f] = 1;
    });
  });
  var V = Object.keys(vocab).length || 1;
  return {
    // Probabilities over the fields for one line. Log-likelihoods are
    // averaged per feature before the softmax, or long lines would make
    // every answer look certain.
    classify: function (text) {
      var fs = scanFeatures(text), ll = {}, max = -Infinity;
      SCAN_CLASSES.forEach(function (c) {
        var sum = 0;
        fs.forEach(function (f) { sum += Math.log(((counts[c][f] || 0) + 0.5) / (totals[c] + 0.5 * V)); });
        ll[c] = sum / Math.max(1, fs.length) * 6;
        if (ll[c] > max) max = ll[c];
      });
      var z = 0, out = {};
      SCAN_CLASSES.forEach(function (c) { out[c] = Math.exp(ll[c] - max); z += out[c]; });
      SCAN_CLASSES.forEach(function (c) { out[c] /= z; });
      return out;
    }
  };
}

function argmaxField(probs) {
  var best = 'other';
  SCAN_CLASSES.forEach(function (c) { if (probs[c] > probs[best]) best = c; });
  return best;
}

function cleanScanLine(l) {
  var lead = labelHits(l)[0];
  if (lead && lead.start === 0) {
    var rest = l.slice(lead.end).replace(/^\s*[:；;：\-–—]?\s*/, '').trim();
    if (rest) l = rest;
  }
  return trimEdges(l);
}

function applyModel(parsed, model) {
  var found = parsed.found, why = parsed.why;
  var lines = scanLines(parsed.raw);
  var used = function (l) {
    var n = looseNorm(cleanScanLine(l));
    return SCAN_FIELDS.some(function (pair) {
      var v = looseNorm(found[pair[0]] || '');
      return v && (v === n || (n.length > 4 && v.indexOf(n) !== -1) || (v.length > 4 && n.indexOf(v) !== -1));
    });
  };
  var scored = lines.map(function (l) { return { line: l, p: model.classify(cleanScanLine(l)) }; });
  parsed.lineProbs = scored;
  // A name the rules picked that reads far more like something else, with
  // a convincing name elsewhere, is swapped.
  if (found.name && !parsed.nameFromLayout) {
    var pn = model.classify(found.name), arg = argmaxField(pn);
    if (arg !== 'name' && pn[arg] >= 0.7) {
      var alt = null;
      scored.forEach(function (s) {
        if (scanNorm(cleanScanLine(s.line)) === scanNorm(found.name)) return;
        if (argmaxField(s.p) === 'name' && s.p.name >= 0.5 && (!alt || s.p.name > alt.p.name)) alt = s;
      });
      if (alt) { found.name = cleanScanLine(alt.line); why.name = t('learned from your coffees'); }
    }
  }
  ['name', 'origin', 'process', 'varietal', 'notes', 'altitude', 'roast'].forEach(function (k) {
    if (found[k]) return;
    var best = null;
    scored.forEach(function (s) {
      if (argmaxField(s.p) !== k || s.p[k] < 0.65 || used(s.line)) return;
      if (!best || s.p[k] > best.p[k]) best = s;
    });
    if (!best) return;
    var v = cleanScanLine(best.line);
    if (k === 'altitude') v = parseAltitudeLoose(v) || v;
    found[k] = v;
    why[k] = t('learned from your coffees');
  });
}

/* ---- roaster layouts ---- */
function textExtent(rows) {
  var x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, hmax = 1;
  rows.forEach(function (r) {
    x0 = Math.min(x0, r.x0); y0 = Math.min(y0, r.y0); x1 = Math.max(x1, r.x1); y1 = Math.max(y1, r.y1);
    hmax = Math.max(hmax, r.h || 0);
  });
  return { x0: x0, y0: y0, w: Math.max(1, x1 - x0), h: Math.max(1, y1 - y0), hmax: hmax };
}
function relRow(r, ext) {
  return { cx: ((r.x0 + r.x1) / 2 - ext.x0) / ext.w, cy: ((r.y0 + r.y1) / 2 - ext.y0) / ext.h, h: (r.h || 0) / ext.hmax };
}

function applyLayout(parsed) {
  var rows = parsed.rows, found = parsed.found, why = parsed.why;
  if (!rows || !rows.length || !found.roasterName) return;
  var lay = scanLearnStore().layouts[scanNorm(found.roasterName)];
  if (!lay) return;
  var ext = textExtent(rows), roasterN = scanNorm(found.roasterName);
  Object.keys(lay.fields).forEach(function (k) {
    var spot = lay.fields[k];
    // A labelled field is read from its label wherever it lands; the
    // spot only finds what has no label.
    if (spot.label && found[k]) return;
    var best = null, bestD = 0.22;
    rows.forEach(function (r) {
      if (spot.label) {
        var lead = labelHits(r.text)[0];
        if (!lead || lead.start !== 0) return;
      }
      if (scanNorm(r.text) === roasterN) return;
      var rel = relRow(r, ext);
      var d = Math.abs(rel.cx - spot.cx) * 0.5 + Math.abs(rel.cy - spot.cy) + Math.abs(rel.h - spot.h) * 0.5;
      if (d < bestD) { bestD = d; best = r; }
    });
    if (!best) return;
    if (found[k] && k !== 'name') return;
    var v = cleanScanLine(best.text);
    if (!v) return;
    found[k] = k === 'altitude' ? (parseAltitudeLoose(v) || v) : v;
    why[k] = tf('where {roaster} prints it', { roaster: found.roasterName });
    if (k === 'name') parsed.nameFromLayout = true;
  });
}

// After a scan is confirmed: what each field turned out to be becomes an
// example, and where it sat is remembered for this roaster.
function learnFromScan(review, final) {
  var store = scanLearnStore();
  var finalNorm = {};
  Object.keys(final).forEach(function (k) { finalNorm[k] = looseNorm(final[k]); });
  Object.keys(final).forEach(function (k) {
    if (k === 'roasterName' && coll('roaster').some(function (r) { return looseNorm(r.name) === finalNorm[k]; })) return;
    store.ex.push([final[k], k]);
  });
  // Lines nobody claimed are the bag's other print — weight, dates, slogans.
  var others = 0;
  review.lines.forEach(function (l) {
    var n = looseNorm(cleanScanLine(l));
    if (others >= 6 || n.length < 3) return;
    var claimed = Object.keys(finalNorm).some(function (k) {
      var v = finalNorm[k];
      return v && (v.indexOf(n) !== -1 || n.indexOf(v) !== -1);
    });
    if (!claimed) { store.ex.push([cleanScanLine(l), 'other']); others++; }
  });
  if (store.ex.length > 400) store.ex = store.ex.slice(-400);

  if (review.rows && review.rows.length && final.roasterName) {
    var key = scanNorm(final.roasterName), ext = textExtent(review.rows);
    var lay = store.layouts[key] || { fields: {}, n: 0 };
    Object.keys(final).forEach(function (k) {
      if (k === 'roasterName') return;
      var v = finalNorm[k], best = null, bestLen = 0;
      review.rows.forEach(function (r) {
        var n = looseNorm(cleanScanLine(r.text));
        if (!n || !v) return;
        if (n === v || n.indexOf(v) !== -1 || v.indexOf(n) !== -1) {
          var len = Math.min(n.length, v.length);
          if (len > bestLen) { bestLen = len; best = r; }
        }
      });
      if (!best || bestLen < 3) return;
      var rel = relRow(best, ext), lead = labelHits(best.text)[0];
      var spot = { cx: rel.cx, cy: rel.cy, h: rel.h, label: lead && lead.start === 0 ? lead.label : '' };
      var old = lay.fields[k];
      // Averaged over the bags seen, so one odd framing doesn't move it far.
      if (old) ['cx', 'cy', 'h'].forEach(function (q) { spot[q] = (old[q] * Math.min(lay.n, 4) + spot[q]) / (Math.min(lay.n, 4) + 1); });
      lay.fields[k] = spot;
    });
    lay.n++;
    store.layouts[key] = lay;
    var keys = Object.keys(store.layouts);
    if (keys.length > 60) delete store.layouts[keys[0]];
  }
  save();
}

function enrichScan(parsed) {
  applyPlaces(parsed);
  matchLibrary(parsed);
  applyLayout(parsed);
  applyModel(parsed, trainFieldModel());
  flagTwin(parsed);
  return parsed;
}
function flagTwin(parsed) {
  var found = parsed.found, why = parsed.why;
  if (!found.name) return;
  var twin = libraryNear(found.name, coll('coffee').map(function (c) { return c.name; }));
  if (twin) { found.name = twin; why.name = (why.name ? why.name + ' · ' : '') + tf('you already have “{name}”', { name: twin }); }
}

/* ---- scan UI ---- */

// Which proposed fields the review sheet offers, in the order the form
// itself asks for them.
var SCAN_FIELDS = [
  ['name', 'Name'], ['roasterName', 'Roaster'], ['origin', 'Origin'],
  ['altitude', 'Altitude'], ['process', 'Process'], ['roast', 'Roast level'],
  ['varietal', 'Varietal'], ['notes', 'Tasting notes']
];

function scanBlockHTML(state) {
  var inner;
  if (state && state.busy) {
    var frac = Math.max(0, Math.min(1, state.progress || 0));
    // The button stays where it was, holding a spinner in place of its
    // label, with the progress under it.
    inner = '<button class="btn btn-primary is-loading" aria-busy="true" aria-disabled="true" tabindex="-1">' +
        '<span class="btn-label">' + ICON.camera + esc(t('Scan label')) + '</span></button>' +
      '<div class="scan-busy"><div class="scan-bar">' +
      '<i style="transform:scaleX(' + frac.toFixed(3) + ')"></i></div>' +
      '<p>' + esc(state.label || t('Reading the label…')) + '</p></div>';
  } else if (state && state.error) {
    inner = '<p class="scan-err">' + esc(state.error) + '</p>' +
      '<button class="btn btn-ghost" data-action="scan-label"><span class="btn-label">' + ICON.camera + esc(t('Try again')) + '</span></button>';
  } else {
    // Quiet until it runs: the form's one orange button is its Save. While
    // reading it turns orange and spins, the one thing happening.
    inner = '<button class="btn btn-ghost" data-action="scan-label"><span class="btn-label">' + ICON.camera + esc(t('Scan label')) + '</span></button>' +
      '<p>' + esc(t('Fill the frame with the label itself, not the whole bag — the panel listing origin, process and notes. Small print needs a close, straight, evenly lit shot. Nothing leaves your device.')) + '</p>';
  }
  return '<div class="scan">' + inner + '</div>';
}

// Repaints just the scan block. A full renderModals() would throw away
// whatever is half-typed in the form, and this runs on every progress tick.
function paintScan(m, state) {
  if (!m || !m.el) return;
  var block = m.el.querySelector('.scan');
  if (!block || !block.isConnected) return;
  var fresh = document.createElement('div');
  fresh.innerHTML = scanBlockHTML(state);
  block.replaceWith(fresh.firstChild);
}

/* The input is attached to the page, not just created, and stays there until
   the picker answers. A detached input can be garbage-collected on iOS while
   the camera or photo library is open — taking a photo is slow enough for it
   to happen — and its change listener goes with it, so the chosen photo was
   silently dropped and the scan had to be started again. */
var pendingPick = null;
function pickImage() {
  if (pendingPick) pendingPick.remove();
  return new Promise(function (resolve) {
    var inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = 'image/*';
    // No `capture` attribute on purpose: leaving it off lets the phone
    // offer both the camera and an existing photo, which matters for a bag
    // already drunk and thrown away.
    inp.hidden = true;
    inp.setAttribute('aria-hidden', 'true');
    document.body.appendChild(inp);
    pendingPick = inp;
    function done(file) {
      inp.remove();
      if (pendingPick === inp) pendingPick = null;
      resolve(file);
    }
    inp.addEventListener('change', function () {
      done(inp.files && inp.files[0] ? inp.files[0] : null);
    });
    inp.addEventListener('cancel', function () { done(null); });
    inp.click();
  });
}

/* Pick a photo, frame the label, read it. Resolves with the parse, or null
   when the person backs out. `m` is the sheet whose scan block shows
   progress. */
function scanPhoto(m) {
  return pickImage().then(function (file) {
    if (!file) return null;
    return openScanCrop(file).then(function (crop) {
      if (crop === null) return null;
      paintScan(m, { busy: true, progress: 0, label: t('Preparing the photo…') });
      return prepScanImage(file, crop || null).then(function (prepped) {
        paintScan(m, { busy: true, progress: 0, label: t('Loading the reader…') });
        function progress(p) { paintScan(m, { busy: true, progress: p, label: t('Reading the label…') }); }
        return runPaddleOCR(prepped.raw || prepped.canvas, progress).catch(function () {
          return runScanOCR(prepped.canvas, progress);
        });
      }).then(function (data) {
        if (stack.indexOf(m) === -1) return null;
        paintScan(m, null);
        var parsed = parseLabel(data);
        parsed.rows = data.rows || null;
        return loadPlaces().catch(function () { return null; }).then(function () {
          return enrichScan(parsed);
        });
      }).then(function (parsed) {
        if (!parsed) return null;
        if (!Object.keys(parsed.found).length && !parsed.raw.trim()) {
          paintScan(m, { error: t('Couldn’t read any text. Try filling the frame with the label, in even light.') });
          return null;
        }
        return parsed;
      });
    });
  }).catch(function (err) {
    var msg = t('Something went wrong reading that photo.');
    if (err && err.message === 'tesseract-network') {
      msg = t('Couldn’t load the text reader — check your connection and try again.');
    } else if (err && err.message === 'decode') {
      msg = t('That file didn’t open as an image.');
    }
    paintScan(m, { error: msg });
    return null;
  });
}

function startLabelScan(m) {
  if (!m || m.type !== 'coffee') return;
  scanPhoto(m).then(function (parsed) {
    if (parsed && stack.indexOf(m) !== -1) openScanReview(m, parsed);
  });
}

/* ---- framing the label ----
   Busy artwork around the text is the reader's worst case, so before
   reading, the photo opens with a frame to drag around the label: move it
   from the middle, size it from a corner, or draw a new one anywhere.
   Resolves with the frame as fractions of the photo, false for the whole
   photo, or null if closed. */
function openScanCrop(file) {
  return new Promise(function (resolve) {
    var url = URL.createObjectURL(file);
    var settled = false;
    function finish(v) {
      if (settled) return;
      settled = true;
      URL.revokeObjectURL(url);
      resolve(v);
    }
    var crop = {
      box: { x: 0.08, y: 0.12, w: 0.84, h: 0.76 },
      onClose: function () { finish(null); },
      finish: function (useBox) {
        var b = crop.box;
        crop.onClose = null;
        closeModal(true);
        finish(useBox ? { x: b.x, y: b.y, w: b.w, h: b.h } : false);
      },
      render: function () {
        var body = '<p class="crop-hint">' + esc(t('Drag the frame around the label — the panel with origin, process and notes. Drag a corner to resize it.')) + '</p>' +
          '<div class="crop-stage"><img src="' + url + '" alt="" draggable="false" />' +
            '<div class="crop-box"><i data-h="tl"></i><i data-h="tr"></i><i data-h="bl"></i><i data-h="br"></i></div></div>';
        var foot = '<button class="btn btn-ghost" data-action="scan-crop-whole">' + esc(t('Whole photo')) + '</button>' +
          '<button class="btn btn-primary" data-action="scan-crop-read">' + esc(t('Read this part')) + '</button>';
        var el = sheet({ title: t('Frame the label'), body: body, foot: foot, narrow: true });
        wireCrop(el, crop);
        return el;
      }
    };
    openModal(crop);
  });
}

function wireCrop(el, crop) {
  var stage = el.querySelector('.crop-stage'), boxEl = el.querySelector('.crop-box');
  var MIN = 0.12;
  function paint() {
    var b = crop.box;
    boxEl.style.left = (b.x * 100) + '%'; boxEl.style.top = (b.y * 100) + '%';
    boxEl.style.width = (b.w * 100) + '%'; boxEl.style.height = (b.h * 100) + '%';
  }
  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  var drag = null;
  stage.addEventListener('pointerdown', function (ev) {
    var r = stage.getBoundingClientRect();
    var px = (ev.clientX - r.left) / r.width, py = (ev.clientY - r.top) / r.height;
    var h = ev.target.getAttribute && ev.target.getAttribute('data-h');
    var b = crop.box;
    var inside = px >= b.x && px <= b.x + b.w && py >= b.y && py <= b.y + b.h;
    drag = { h: h || (inside ? 'move' : 'new'), px: px, py: py, start: { x: b.x, y: b.y, w: b.w, h: b.h }, r: r };
    if (drag.h === 'new') { crop.box = { x: px, y: py, w: 0, h: 0 }; drag.start = { x: px, y: py, w: 0, h: 0 }; drag.h = 'br'; }
    stage.setPointerCapture(ev.pointerId);
    ev.preventDefault();
  });
  stage.addEventListener('pointermove', function (ev) {
    if (!drag) return;
    var px = clamp((ev.clientX - drag.r.left) / drag.r.width, 0, 1), py = clamp((ev.clientY - drag.r.top) / drag.r.height, 0, 1);
    var dx = px - drag.px, dy = py - drag.py, s = drag.start, b;
    if (drag.h === 'move') {
      b = { x: clamp(s.x + dx, 0, 1 - s.w), y: clamp(s.y + dy, 0, 1 - s.h), w: s.w, h: s.h };
    } else {
      var x1 = s.x, y1 = s.y, x2 = s.x + s.w, y2 = s.y + s.h;
      if (drag.h.charAt(1) === 'l') x1 = clamp(s.x + dx, 0, x2 - MIN); else x2 = clamp(s.x + s.w + dx, Math.min(1, x1 + MIN), 1);
      if (drag.h.charAt(0) === 't') y1 = clamp(s.y + dy, 0, y2 - MIN); else y2 = clamp(s.y + s.h + dy, Math.min(1, y1 + MIN), 1);
      b = { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
    }
    crop.box = b;
    paint();
  });
  function end() {
    if (!drag) return;
    drag = null;
    var b = crop.box;
    // A tap outside the frame draws a box too small to read; give it room.
    if (b.w < MIN || b.h < MIN) crop.box = { x: Math.min(b.x, 1 - MIN), y: Math.min(b.y, 1 - MIN), w: Math.max(b.w, MIN), h: Math.max(b.h, MIN) };
    paint();
  }
  stage.addEventListener('pointerup', end);
  stage.addEventListener('pointercancel', end);
  paint();
}

/* ---- matching the library ----
   What's already in the library is the best spelling check there is. OCR
   seldom reads a name perfectly but usually gets close, so a value within a
   letter or two of one you've used before takes your spelling, and a
   coffee you already have is flagged before it's added twice. */
function libraryNear(value, candidates) {
  var v = scanNorm(value);
  if (!v) return '';
  var best = '', bestD = Infinity;
  candidates.forEach(function (c) {
    var n = scanNorm(c);
    if (!n || n.length < 4) return;
    if (n === v) { best = c; bestD = 0; return; }
    var d = editDistance(v, n), budget = Math.max(1, Math.floor(n.length / 6));
    if (d <= budget && d < bestD) { best = c; bestD = d; }
  });
  return best;
}

function matchLibrary(parsed) {
  var found = parsed.found, why = parsed.why;
  var coffees = coll('coffee');
  function distinct(k) {
    var seen = {}, out = [];
    coffees.forEach(function (c) { var v = (c[k] || '').trim(); if (v && !seen[v.toLowerCase()]) { seen[v.toLowerCase()] = 1; out.push(v); } });
    return out;
  }
  // Roaster: a line, or a run of its words, close to a roaster on record.
  if (!found.roasterName) {
    var lines = parsed.raw.split(/\r?\n/);
    coll('roaster').some(function (ro) {
      var rn = scanNorm(ro.name), span = rn.split(' ').length;
      if (rn.length < 4) return false;
      return lines.some(function (line) {
        var words = scanNorm(line).split(' ');
        for (var i = 0; i + span <= words.length; i++) {
          if (libraryNear(words.slice(i, i + span).join(' '), [ro.name])) {
            found.roasterName = ro.name;
            why.roasterName = t('close to a roaster in your library');
            return true;
          }
        }
        return false;
      });
    });
  }
  // The roaster's name set above the coffee's gets read as part of it
  // ("Moka Clubc FAZENDA SERTÃO"); take it back out.
  if (found.roasterName && found.name) {
    var rw = scanNorm(found.roasterName).split(' ').length;
    var nw = found.name.split(/\s+/);
    if (nw.length > rw && libraryNear(nw.slice(0, rw).join(' '), [found.roasterName])) found.name = nw.slice(rw).join(' ');
    else if (nw.length > rw && libraryNear(nw.slice(-rw).join(' '), [found.roasterName])) found.name = nw.slice(0, -rw).join(' ');
  }
  ['origin', 'varietal', 'process', 'roast'].forEach(function (k) {
    if (!found[k]) return;
    // Varieties also check the reader's own list, so a first "Bourbon
    // Amarel0" comes out right before the library has one to copy.
    var near = libraryNear(found[k], distinct(k).concat(k === 'varietal' ? VARIETAL_TERMS : []));
    if (near && near !== found[k]) {
      found[k] = near;
      why[k] = (why[k] ? why[k] + ' · ' : '') + t('spelling corrected to a known name');
    }
  });
  return parsed;
}

// The lines worth offering to tap into a field: each once, and not debris.
function scanLines(raw) {
  var seen = {}, out = [];
  raw.split(/\r?\n/).forEach(function (l) {
    l = trimEdges(l.replace(/\s+/g, ' '));
    var n = scanNorm(l), letters = (l.match(/[A-Za-zÀ-ɏ0-9]/g) || []).length;
    if (!n || seen[n] || letters < 3 || letters / l.length < 0.6) return;
    seen[n] = 1;
    out.push(l);
  });
  return out.slice(0, 60);
}

/* The review step. Nothing the scanner found is written to the form until
   it's confirmed here: OCR on a curved foil bag is wrong often enough that
   silently overwriting typed fields would be the worst possible behaviour.
   Every field is listed, found or not; "Pick text" on one shows the lines
   the reader saw, to tap into it. */
function openScanReview(parent, parsed) {
  var review = {
    values: {}, take: {}, why: {}, active: '',
    lines: scanLines(parsed.raw),
    raw: parsed.raw,
    rows: parsed.rows || null,
    probs: parsed.lineProbs || null,
    capture: function () {
      var el = review.el;
      if (!el) return;
      SCAN_FIELDS.forEach(function (pair) {
        var k = pair[0];
        var v = el.querySelector('[data-val="' + k + '"]'), tk = el.querySelector('[data-take="' + k + '"]');
        if (v) review.values[k] = v.value;
        if (tk) review.take[k] = tk.checked;
      });
    },
    putLine: function (i) {
      review.capture();
      var line = review.lines[i];
      if (!line) return;
      var k = review.active;
      if (!k) {
        // No field picked yet: the first empty one.
        SCAN_FIELDS.some(function (pair) { if (!(review.values[pair[0]] || '').trim()) { k = pair[0]; return true; } return false; });
        k = k || 'name';
      }
      // "Processo: Natural" goes in as "Natural": a label the line starts
      // with names the field, it isn't part of the value.
      var lead = labelHits(line)[0];
      if (lead && lead.start === 0) {
        var rest = line.slice(lead.end).replace(/^\s*[:；;：\-–—]?\s*/, '').trim();
        if (rest) line = rest;
      }
      var cur = (review.values[k] || '').trim();
      review.values[k] = (k === 'notes' && cur) ? cur + ', ' + line : line;
      // One line, one field: picked here, it leaves any other field it had
      // been guessed into.
      var ln = looseNorm(line);
      SCAN_FIELDS.forEach(function (pair) {
        var o = pair[0];
        if (o === k || looseNorm(review.values[o] || '') !== ln) return;
        review.values[o] = '';
        review.take[o] = false;
        review.why[o] = '';
      });
      review.take[k] = true;
      review.why[k] = t('picked from what it read');
      review.active = '';
      renderModals();
    },
    pick: function (k) {
      review.capture();
      review.active = review.active === k ? '' : k;
      renderModals();
      var row = review.el && review.el.querySelector('[data-row="' + k + '"]');
      if (row && review.active) row.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    },
    render: function () {
      // Picking a field: the lines that most look like it come first.
      function chipList(k) {
        var order = review.lines.map(function (l, i) { return i; });
        if (k && review.probs) {
          var pOf = function (i) {
            var hit = review.probs.filter(function (s) { return s.line === review.lines[i]; })[0];
            return hit ? hit.p[k] || 0 : 0;
          };
          order.sort(function (a, b) { return pOf(b) - pOf(a); });
        }
        return '<div class="scan-lines">' + order.map(function (i) {
          return '<button type="button" class="scan-line" data-action="scan-line" data-i="' + i + '">' + esc(review.lines[i]) + '</button>';
        }).join('') + '</div>';
      }
      var rows = SCAN_FIELDS.map(function (pair) {
        var k = pair[0], val = review.values[k] || '', picking = review.active === k;
        var current = (parent.draft[k] || '').trim();
        var clash = val && current && current.toLowerCase() !== val.trim().toLowerCase();
        return '<div class="scan-row' + (picking ? ' is-active' : '') + (val ? '' : ' is-empty') + '" data-row="' + k + '">' +
          '<div class="scan-row-head"><label class="scan-take"><input type="checkbox" data-take="' + k + '"' + (review.take[k] ? ' checked' : '') + ' />' +
            '<span>' + esc(t(pair[1])) + '</span></label>' +
            (review.lines.length ? '<button type="button" class="scan-pick" data-action="scan-pick" data-k="' + k + '" aria-expanded="' + picking + '">' +
              esc(t(picking ? 'Done' : 'Pick text')) + '</button>' : '') + '</div>' +
          '<input class="inp" data-val="' + k + '" value="' + esc(val) + '" placeholder="' + esc(t('Pick text, or type it')) + '" />' +
          ((review.why[k] || clash) ? '<p class="scan-why">' + esc(review.why[k] || '') +
            (clash ? ' · ' + esc(tf('replaces “{v}”', { v: current })) : '') + '</p>' : '') +
          (picking ? '<p class="scan-pick-hint">' + esc(tf('Tap what belongs in {field}:', { field: t(pair[1]).toLowerCase() })) + '</p>' + chipList(k) : '') +
        '</div>';
      }).join('');
      var chips = review.lines.length
        ? '<details class="scan-raw"><summary>' + esc(t('Everything it read')) + '</summary>' + chipList('') + '</details>'
        : '';
      var body = '<div class="scan-review">' + rows + chips + '</div>';
      var foot = '<button class="btn btn-ghost" data-action="close-modal">' + esc(t('Cancel')) + '</button>' +
        '<button class="btn btn-primary" data-action="apply-scan">' + esc(t('Fill fields')) + '</button>';
      var el = sheet({ title: t('What the label says'), body: body, foot: foot, narrow: true });
      // Picking a field to fill: focusing its value marks it, without a
      // re-render that would steal the caret.
      el.addEventListener('focusin', function (ev) {
        var k = ev.target.getAttribute && ev.target.getAttribute('data-val');
        if (!k) return;
        review.active = k;
        [].forEach.call(el.querySelectorAll('.scan-row'), function (r) { r.classList.toggle('is-active', r.getAttribute('data-row') === k); });
      });
      el.addEventListener('input', function (ev) {
        var k = ev.target.getAttribute && ev.target.getAttribute('data-val');
        if (!k) return;
        var tk = el.querySelector('[data-take="' + k + '"]');
        if (tk && ev.target.value.trim()) tk.checked = true;
      });
      return el;
    },
    applyScan: function () {
      review.capture();
      var final = {};
      SCAN_FIELDS.forEach(function (pair) {
        var k = pair[0], v = (review.values[k] || '').trim();
        if (review.take[k] && v) { parent.draft[k] = v; final[k] = v; }
      });
      try { learnFromScan(review, final); } catch (e) { /* learning is a bonus, never a blocker */ }
      // closeModal re-renders the stack, and the parent form builds from
      // its draft — so the filled values appear without disturbing
      // anything already typed into it.
      closeModal();
    }
  };
  SCAN_FIELDS.forEach(function (pair) {
    var k = pair[0];
    if (parsed.found[k]) { review.values[k] = parsed.found[k]; review.take[k] = true; review.why[k] = parsed.why[k] || ''; }
  });
  openModal(review);
}

/* ---------------------------------------------------------
   10. Entity form (coffee / grinder / method / style)
   --------------------------------------------------------- */

function openEntityForm(type, existing, onSaved, prefill) {
  var def = ENTITIES[type];
  var draft = existing ? JSON.parse(JSON.stringify(existing)) : { id: '' };
  // The roaster is edited by name and resolved back to a record on save.
  if (type === 'coffee') draft.roasterName = existing ? roasterNameOf(existing) : '';
  // Adding a coffee from the recipe form carries the roaster already chosen
  // there, so the new coffee lands inside the filter that opened this form.
  if (!existing && prefill) {
    for (var pk in prefill) if (Object.prototype.hasOwnProperty.call(prefill, pk)) draft[pk] = prefill[pk];
  }
  var m = {
    draft: draft,
    capture: function () { readEntityForm(m, def); },
    render: function () {
      var d = m.draft;
      var body = def.fields.map(function (f) {
        var val = esc(d[f.k] == null ? '' : d[f.k]);
        var control;
        if (f.kind === 'autocomplete') {
          // Free text backed by a datalist of roasters already on record.
          // Typing reuses an existing one — so the same roaster doesn't end up
          // spelled three different ways — and an unrecognised name simply
          // creates it on save, with no separate "add a roaster" detour.
          var dl = 'dl-' + f.k;
          var listOpts = allRoasters().map(function (ro) {
            return '<option value="' + esc(ro.name) + '"></option>';
          }).join('');
          control = '<input class="inp" id="e-' + f.k + '" data-k="' + f.k + '" list="' + dl + '" ' +
            'value="' + val + '" placeholder="' + esc(t(f.ph || '')) + '" autocomplete="off" />' +
            '<datalist id="' + dl + '">' + listOpts + '</datalist>';
        } else if (f.kind === 'choice') {
          // A fixed list. A value typed in other words is read for its
          // meaning; one that names nothing stays as an extra choice, so
          // saving the form never loses it.
          var cur = (f.read && f.read(d[f.k])) || (d[f.k] || '');
          var opts = (typeof f.choices === 'function' ? f.choices() : f.choices).slice();
          if (cur && opts.indexOf(cur) < 0) opts.push(cur);
          control = '<select class="inp" id="e-' + f.k + '" data-k="' + f.k + '"' + (f.req ? ' required' : '') + '>' +
            // Mandatory: nothing is picked for you, and nothing saves unpicked.
            (cur ? '' : '<option value="" disabled selected>' + esc(t('Choose a type')) + '</option>') +
            opts.map(function (o) {
              return '<option value="' + esc(o) + '"' + (o === cur ? ' selected' : '') + '>' + esc(t(o)) + '</option>';
            }).join('') + '</select>';
        } else if (f.kind === 'country') {
          // Where the beans grew, for the origins map and the Explorer
          // badge. Until one is picked it follows what the Origin names
          // (data-auto), typed or read off the bag.
          var picked = d[f.k] || originCountry(d.origin) || 'none';
          var byName = ORIGIN_COUNTRIES.map(function (row) { return row[0]; })
            .sort(function (a, b) { return countryName(a).localeCompare(countryName(b), locale()); });
          control = '<select class="inp" id="e-' + f.k + '" data-k="' + f.k + '"' + (d[f.k] ? '' : ' data-auto') + '>' +
            '<option value="none"' + (picked === 'none' ? ' selected' : '') + '>' + esc(t('Not set')) + '</option>' +
            byName.map(function (code) {
              return '<option value="' + code + '"' + (code === picked ? ' selected' : '') + '>' + esc(countryName(code)) + '</option>';
            }).join('') + '</select>';
        } else if (f.kind === 'ratio') {
          // Always one part coffee: the "1:" is fixed and only the water
          // side is typed. Stored whole ("1:16"), as recipes read it.
          var parts = String(d[f.k] || '').replace(/^\s*1\s*:\s*/, '');
          control = '<label class="inp inp-ratio" for="e-' + f.k + '"><span aria-hidden="true">1 :</span>' +
            '<input id="e-' + f.k + '" data-k="' + f.k + '" data-ratio value="' + esc(parts) + '" placeholder="' + esc(f.ph || '') + '" ' +
            'inputmode="decimal" autocomplete="off" aria-label="' + esc(t('Water per gram of coffee')) + '" /></label>';
        } else if (f.area) {
          control = '<textarea class="inp" id="e-' + f.k + '" data-k="' + f.k + '" placeholder="' + esc(t(f.ph || '')) + '">' + val + '</textarea>';
        } else {
          control = '<input class="inp" id="e-' + f.k + '" data-k="' + f.k + '" value="' + val + '" placeholder="' + esc(t(f.ph || '')) + '" />';
        }
        return '<div class="field"><label for="e-' + f.k + '">' + esc(t(f.l)) + (f.req ? '' : ' <span style="text-transform:none;letter-spacing:0">(' + esc(t('optional')) + ')</span>') + '</label>' +
          control + '</div>';
      }).join('');
      // Only coffees have a printed label to read, so only coffees get the
      // scanner — and it sits above the fields, since it fills them.
      if (type === 'coffee') body = scanBlockHTML() + body;
      // A style is the one entity that carries a process, not just facts —
      // so it gets the step builder under its plain fields.
      if (type === 'style') body += '<div id="styleSteps">' + styleStepsSectionHTML(d) + '</div>';
      var foot = '<button class="btn btn-ghost" data-action="close-modal">' + esc(t('Cancel')) + '</button>' +
        '<button class="btn btn-primary" data-action="save-entity">' +
          esc(d.id ? t('Save changes') : t('Add ' + def.label.toLowerCase())) + '</button>';
      return sheet({ title: t((d.id ? 'Edit ' : 'Add ') + def.label.toLowerCase()), body: body, foot: foot, narrow: type !== 'style' });
    },
    type: type,
    onSaved: onSaved
  };
  openModal(m);
}

function readEntityForm(m, def) {
  if (!m.el) return;
  // Guarded on rows existing: a built-in formula style renders no builder at
  // all, and reading it blind would wipe the steps of anything that has them.
  var rows = m.el.querySelectorAll('.stepbuild-row');
  if (rows.length) {
    m.draft.steps = [].map.call(rows, function (row) {
      return {
        t: normTime(row.querySelector('[data-s="t"]').value),
        label: row.querySelector('[data-s="label"]').value.trim(),
        water: row.querySelector('[data-s="water"]').value.trim()
      };
    });
  }
  def.fields.forEach(function (f) {
    var input = m.el.querySelector('[data-k="' + f.k + '"]');
    if (!input) return;
    var v = input.value.trim();
    // Still following the origin: stored as unset, so the origin keeps deciding.
    if (f.kind === 'country' && input.hasAttribute('data-auto')) v = '';
    if (f.kind === 'ratio') {
      // Whatever was typed or pasted ("16", "1:16", "15,5") becomes "1:16".
      v = v.replace(/^1\s*:\s*/, '').replace(',', '.');
      v = v ? '1:' + v : '';
    }
    m.draft[f.k] = v;
  });
}

function saveEntity(m) {
  var def = ENTITIES[m.type];
  readEntityForm(m, def);
  var d = m.draft;
  if (!d.name) { showFieldError(m, '#e-name', t('Give it a name first.')); return; }
  var badRatio = def.fields.filter(function (f) {
    return f.kind === 'ratio' && d[f.k] && !(Number(d[f.k].slice(2)) > 0);
  })[0];
  if (badRatio) { showFieldError(m, '#e-' + badRatio.k, t('The ratio needs a number of grams of water, like 16.')); return; }
  var missing = def.fields.filter(function (f) { return f.req && f.k !== 'name' && !d[f.k]; })[0];
  if (missing) { showFieldError(m, '#e-' + missing.k, t('Choose a type first.')); return; }
  // Two of the same name can't be told apart in a picker. Coffees may share
  // a name across roasters ("Bourbon" from two of them), not within one.
  var key = function (v) { return String(v || '').trim().toLowerCase(); };
  var clash = coll(m.type).filter(function (e) {
    return e.id !== d.id && key(e.name) === key(d.name) &&
      (m.type !== 'coffee' || key(roasterNameOf(e)) === key(d.roasterName));
  })[0];
  if (clash) { showFieldError(m, '#e-name', tf('You already have one called “{name}”.', { name: clash.name })); return; }
  // Drop the blank row the builder always keeps at the end, remembering
  // which row each kept step came from so a problem can point at it.
  if (d.steps) {
    var rowOf = [];
    d.steps = d.steps.filter(function (s, i) {
      var keep = s.t || s.label || s.water;
      if (keep) rowOf.push(i);
      return keep;
    });
    d.steps.forEach(function (s) { s.water = numIn(s.water); });
    var bad = stepsProblem(d.steps, true);
    if (bad) {
      var row = m.el && m.el.querySelectorAll('.stepbuild-row')[rowOf[bad.step - 1]];
      showFieldError(m, row && row.querySelector('[data-s="' + bad.key + '"]'), bad.text);
      return;
    }
    d.steps.forEach(function (s) { if (s.water === '') s.water = 0; });
  }

  // Resolve the typed roaster name to a record: reuse an existing one when
  // the name matches (case- and space-insensitively, so "Moka Clube" and
  // "moka clube " are the same roaster), otherwise create it now. roasterName
  // itself is a form-only field and never gets stored on the coffee.
  if (m.type === 'coffee') {
    var typed = (d.roasterName || '').trim();
    delete d.roasterName;
    if (!typed) {
      d.roasterId = '';
    } else {
      var match = coll('roaster').filter(function (ro) {
        return (ro.name || '').trim().toLowerCase() === typed.toLowerCase();
      })[0];
      if (!match) {
        match = { id: uid('roa'), name: typed, location: '', createdAt: Date.now() };
        coll('roaster').push(match);
      }
      d.roasterId = match.id;
    }
    d.roaster = typed;   // legacy mirror, kept readable by older tabs
  }

  if (d.id) {
    var existing = findIn(m.type, d.id);
    for (var k in d) if (Object.prototype.hasOwnProperty.call(d, k)) existing[k] = d[k];
  } else {
    d.id = uid(m.type.slice(0, 3));
    d.createdAt = Date.now();
    coll(m.type).push(d);
  }
  save();

  // Pop this modal *before* re-rendering, so the callback can write into the
  // parent form's draft and have that draft be what gets painted.
  var cb = m.onSaved;
  stack.pop();
  if (cb) cb(d.id);
  renderModals();
  render();
  toast(t(def.label + ' saved.'));
}

/* ---------------------------------------------------------
   11. Library manager
   --------------------------------------------------------- */

/* ---- library ----
   A destination, not a modal. It is reached from the nav, so it keeps the
   nav: a full-screen page laid over the tab bar hid the very control you
   used to get here, and left the Library tab lit behind a sheet covering
   it. Entity forms still open as pages on top — those are tasks you
   finish and leave, which is a different thing from a place you are. */
var libraryTab = 'coffee';
var libraryQuery = '';

function libraryListHTML(tab) {
  var def = ENTITIES[tab];
  var all = coll(tab).slice().sort(function (a, b) { return a.name.localeCompare(b.name); });
  var q = libraryQuery.trim().toLowerCase();
  // Matches the meta line too, so a coffee is findable by its roaster,
  // origin or process — the things actually printed on the row.
  var list = q ? all.filter(function (e) {
    return (e.name + ' ' + (def.meta(e) || '')).toLowerCase().indexOf(q) !== -1;
  }) : all;

  if (!all.length) {
    return emptyState({ art: ES_ART[tab](), title: t(LIBRARY_EMPTY[tab][0]), copy: t(LIBRARY_EMPTY[tab][1]),
      actions: '<button class="btn btn-primary es-btn" data-action="lib-add" data-type="' + tab + '">' + libraryAddHTML() + '</button>' +
        (tab === 'coffee' ? '<button class="es-link" data-action="lib-scan">' + esc(t('Scan a bag’s label')) + '</button>' : '') });
  }
  if (!list.length) {
    return emptyState({ art: ES_ART.search(), title: t('Nothing matches') + ' “' + libraryQuery.trim() + '”',
      copy: t('Try a shorter search, or clear it to see all ') + coll(tab).length + ' ' + t(ENTITIES[tab].plural.toLowerCase()) + '.',
      actions: '<button class="btn es-btn es-btn-quiet" data-action="lib-clear-search">' + esc(t('Clear search')) + '</button>' +
        '<button class="es-link" data-action="lib-add" data-type="' + tab + '">' + esc(t('Add ' + def.label.toLowerCase())) + '</button>' });
  }
  return list.map(function (e) {
    var used = def.usedBy ? def.usedBy(e.id) : state.recipes.filter(function (r) { return r[def.ref] === e.id; }).length;
    var noun = def.usedLabel || 'recipe';
    var meta = def.meta(e);
    return '<div class="list-item">' +
      '<div class="txt"><div class="nm">' + esc(e.name) + '</div>' +
        (meta ? '<div class="mt">' + esc(meta) + '</div>' : '') + '</div>' +
      '<span class="cnt">' + used + ' ' + (used === 1 ? noun : noun + 's') + '</span>' +
      '<button class="iconbtn" data-action="lib-edit" data-type="' + tab + '" data-id="' + esc(e.id) + '" aria-label="' + esc(t('Edit')) + '">' + ICON.edit + '</button>' +
      '<button class="iconbtn danger" data-action="lib-del" data-type="' + tab + '" data-id="' + esc(e.id) + '" aria-label="' + esc(t('Delete')) + '">' + ICON.trash + '</button>' +
    '</div>';
  }).join('');
}

function libraryTabsHTML() {
  return Object.keys(ENTITIES).map(function (tab) {
    return '<button data-action="lib-tab" data-type="' + tab + '" class="' + (tab === libraryTab ? 'on' : '') + '" ' +
      'aria-pressed="' + (tab === libraryTab ? 'true' : 'false') + '">' +
      esc(t(ENTITIES[tab].plural)) + ' <span class="tab-count">' + coll(tab).length + '</span></button>';
  }).join('');
}

function librarySearchPlaceholder() {
  return t('Search ') + t(ENTITIES[libraryTab].plural.toLowerCase()) + '…';
}

function libraryAddHTML() {
  var def = ENTITIES[libraryTab];
  return ICON.plus + '<span>' + esc(t('Add ' + def.label.toLowerCase())) + '</span>';
}

function renderLibrary() {
  view.classList.remove('view-enter');
  view.innerHTML = '<div class="library">' +
    '<div class="library-head">' +
      '<h1>' + esc(t('Library')) + '</h1>' +
      '<p>' + esc(t('Coffees, roasters and gear your recipes refer to. Edit one here and every recipe using it follows.')) + '</p>' +
    '</div>' +
    '<div class="tabs" id="libTabs">' + libraryTabsHTML() + '</div>' +
    '<div class="search library-search">' + ICON.search +
      '<input id="libQ" type="search" autocomplete="off" value="' + esc(libraryQuery) + '" ' +
        'placeholder="' + esc(librarySearchPlaceholder()) + '" aria-label="' + esc(librarySearchPlaceholder()) + '" />' +
    '</div>' +
    // Above the list, not below it: at the foot of fifty-eight coffees,
    // adding one meant scrolling past every coffee you already had.
    '<button class="btn btn-primary library-add" data-action="lib-add" data-type="' + libraryTab + '">' +
      libraryAddHTML() + '</button>' +
    '<div class="list" id="libList">' + libraryListHTML(libraryTab) + '</div>' +
  '</div>';
  syncLibraryAdd();
  window.scrollTo(0, 0);
  tabsLens(document.getElementById('libTabs'));
}

/* Swaps the tab strip and the list in place. A full re-render rebuilt the
   whole page for what is a change of context inside it, which reads as a
   reload and throws away your scroll position. */
function paintLibraryList() {
  var list = document.getElementById('libList');
  if (list) list.innerHTML = libraryListHTML(libraryTab);
  syncLibraryAdd();
}

// An empty list carries its own Add, so the one above it steps aside
// rather than offering the same thing twice.
function syncLibraryAdd() {
  var add = document.querySelector('.library-add'), list = document.getElementById('libList');
  if (add && list) add.style.display = list.querySelector('.es') ? 'none' : '';
}

function paintLibraryTab() {
  var tabs = document.getElementById('libTabs');
  var list = document.getElementById('libList');
  var add = document.querySelector('.library-add');
  if (!tabs || !list) { renderLibrary(); return; }
  // The search does not carry across tabs: a term that found a coffee
  // would land on Grinders as an empty list with no obvious cause.
  libraryQuery = '';
  var q = document.getElementById('libQ');
  if (q) { q.value = ''; q.placeholder = librarySearchPlaceholder(); }
  tabs.innerHTML = libraryTabsHTML();
  list.innerHTML = libraryListHTML(libraryTab);
  if (add) {
    add.innerHTML = libraryAddHTML();
    add.setAttribute('data-type', libraryTab);
  }
  syncLibraryAdd();
}

function deleteEntity(type, id) {
  var def = ENTITIES[type];
  var e = findIn(type, id);
  if (!e) return;
  var used = def.usedBy ? def.usedBy(id) : state.recipes.filter(function (r) { return r[def.ref] === id; }).length;
  var noun = def.usedLabel || 'recipe';
  // A recipe can't be without its coffee or its method — its title, its
  // timer and its drawing hang off them — so those stay until nothing uses
  // them. Everything else lets go cleanly instead of leaving a dangling id.
  if (used && (type === 'coffee' || type === 'method')) {
    toast(tf(used === 1 ? '1 recipe uses “{name}” — move it to another one first.'
      : '{n} recipes use “{name}” — move them to another one first.', { n: used, name: e.name }));
    return;
  }
  var after = {
    style: 'They keep their steps as their own.',
    grinder: 'They keep their grind size, with no grinder set.',
    roaster: 'They stay, with no roaster set.'
  }[type];
  var body = '<p>' + esc(tf('Delete “{name}”?', { name: e.name })) + '</p>' +
    (used ? '<p>' + esc(tf('It is used by {n} {what}.', { n: used, what: tPlural(used, noun, noun + 's') }) + ' ' + t(after)) + '</p>' : '');
  confirmDanger({
    title: t('Delete ' + def.label.toLowerCase()),
    body: body,
    confirmLabel: t('Delete'),
    onConfirm: function () {
      closeModal();
      state.recipes.forEach(function (r) {
        if (r[def.ref] !== id) return;
        // Copy the schedule over before the style goes, so the timer and
        // its pours carry on exactly as they were.
        if (type === 'style') r.steps = effectiveSteps(r).map(function (st) {
          return { t: st.t || '', label: st.label || '', water: Number(st.water) || 0 };
        });
        r[def.ref] = '';
      });
      // The legacy name string too: left behind, the next load would read it
      // and bring the roaster straight back.
      if (type === 'roaster') state.coffees.forEach(function (c) {
        if (c.roasterId === id) { c.roasterId = ''; c.roaster = ''; }
      });
      state[def.coll] = coll(type).filter(function (x) { return x.id !== id; });
      save();
      renderModals();
      render();
      toast(t(def.label + ' deleted.'));
    }
  });
}

/* ---------------------------------------------------------
   12. Import / export / reset
   --------------------------------------------------------- */

function exportData() {
  var blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
  var url = URL.createObjectURL(blob);
  var a = document.createElement('a');
  a.href = url;
  a.download = 'brew-library-' + new Date().toISOString().slice(0, 10) + '.json';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  toast(t('Exported.'));
}

function importData(file) {
  var reader = new FileReader();
  reader.onload = function () {
    var data;
    try {
      data = JSON.parse(reader.result);
      if (!data || !Array.isArray(data.recipes) || !Array.isArray(data.coffees)) throw new Error('bad shape');
    } catch (e) {
      toast(t('That file does not look like a Brew Library export.'));
      return;
    }
    var have = state.recipes.length, incoming = data.recipes.length;
    confirmDanger({
      title: t('Replace your library'),
      body: '<p>' + esc(tf('Replace your current library — {a} — with the imported file ({b})?', {
          a: have + ' ' + tPlural(have, 'recipe', 'recipes'),
          b: incoming + ' ' + tPlural(incoming, 'recipe', 'recipes')
        })) + '</p>' +
        '<p>' + esc(t('This cannot be undone — export a backup first if unsure.')) + '</p>',
      confirmLabel: t('Replace library'),
      onConfirm: function () {
        closeModal();
        state = normalizeLibrary(data);
        save();
        render();
        toast(t('Library imported.'));
      }
    });
  };
  reader.readAsText(file);
}

function resetAll() {
  var n = state.recipes.length;
  confirmDanger({
    title: t('Reset the library'),
    body: '<p>' + esc(t('Reset the library back to the starter data?')) + '</p>' +
      '<p>' + esc(n
        ? tf('Every recipe and coffee you added will be deleted — including {n} you currently have.', { n: n + ' ' + tPlural(n, 'recipe', 'recipes') })
        : t('Every recipe and coffee you added will be deleted.')) + '</p>',
    confirmLabel: t('Reset library'),
    onConfirm: function () {
      closeModal();
      initialLibraryFor(currentUser).then(function (fresh) {
        state = normalizeLibrary(fresh);
        save({ keepPristine: true });
        location.hash = '#/';
        render();
        toast(t('Library reset.'));
      });
    }
  });
}

/* ---------------------------------------------------------
   13. Events
   --------------------------------------------------------- */

// Both popovers dismiss on any click outside themselves. The detail menu is
// rebuilt by render(), so it's looked up fresh rather than cached.
function closeMenu() {
  var app = document.getElementById('appMenu');
  if (app) app.hidden = true;
  var detail = document.getElementById('detailMenu');
  if (detail) {
    detail.hidden = true;
    var trigger = document.querySelector('[data-action="toggle-detail-menu"]');
    if (trigger) trigger.setAttribute('aria-expanded', 'false');
  }
}

document.addEventListener('click', function (ev) {
  var btn = ev.target.closest('[data-action]');
  var menu = ev.target.closest('#appMenu, [data-action="toggle-menu"], #detailMenu, [data-action="toggle-detail-menu"]');
  if (!menu) closeMenu();
  if (!btn) return;

  var action = btn.getAttribute('data-action');
  var id = btn.getAttribute('data-id');
  var type = btn.getAttribute('data-type');
  var top = stack[stack.length - 1];

  switch (action) {
    case 'home': return;

    case 'toggle-menu':
      ev.preventDefault();
      var mn = document.getElementById('appMenu');
      mn.hidden = !mn.hidden;
      return;

    case 'toggle-detail-menu':
      ev.preventDefault();
      var dm = document.getElementById('detailMenu');
      if (!dm) return;
      dm.hidden = !dm.hidden;
      btn.setAttribute('aria-expanded', dm.hidden ? 'false' : 'true');
      return;

    case 'new-recipe':
      ev.preventDefault();
      if (!state.coffees.length) {
        openEntityForm('coffee', null, function () { openRecipeForm(null); });
        toast(t('Add a coffee first — then the recipe.'));
        return;
      }
      openRecipeForm(null);
      return;

    case 'set-theme':
      ev.preventDefault();
      var themeBox = btn.closest('.segs');
      var themeFrom = lensPos(themeBox);
      setTheme(btn.getAttribute('data-theme-choice') || 'auto');
      Array.prototype.forEach.call(themeBox.querySelectorAll('.seg'), function (b) {
        b.classList.toggle('on', b === btn);
      });
      tabsLens(themeBox, themeFrom);
      return;

    case 'badge-info':
      ev.preventDefault();
      openBadge(id);
      return;

    case 'set-lang':
      ev.preventDefault();
      setLang(btn.getAttribute('data-lang') || 'auto');
      closeMenu();
      translateMarkup();
      renderModals();
      render();
      return;

    case 'open-library': ev.preventDefault(); location.hash = '#/library'; return;

    case 'fav':
      ev.preventDefault(); ev.stopPropagation();
      var fr = recipeById(id);
      if (!fr) return;
      fr.fav = !fr.fav;
      save();
      render();
      // v3 gives the favourite mark the system's only spring. render()
      // rebuilds the DOM, so the animation class goes on afterwards —
      // otherwise every already-favourited mark would pop on each render.
      if (fr.fav) {
        Array.prototype.forEach.call(
          document.querySelectorAll('.fav[data-id="' + id + '"]'),
          function (el) { el.classList.add('pop'); }
        );
      }
      return;

    case 'timer':
      ev.preventDefault(); ev.stopPropagation();
      openTimer(id);
      return;

    case 'timer-toggle':
      ev.preventDefault();
      if (!timer) return;
      // Once the ring has closed the same button becomes "brew again".
      if (timer.elapsed >= timer.plan.total) timerReset(true);
      else timerRun(!timer.running);
      return;

    case 'timer-reset':
      ev.preventDefault();
      timerReset();
      return;

    case 'timer-mute':
      ev.preventDefault();
      timerMuted = !timerMuted;
      saveTimerMuted();
      // Unmuting is itself a gesture, so take it as permission to start audio
      // and confirm with the cue the user just re-enabled.
      if (!timerMuted) { timerAudio(); timerCue('warn'); }
      timerControls();
      return;

    // v3's BrewTimer offers a skip — you're ahead of the schedule and
    // want the next instruction now, not in twenty seconds.
    case 'timer-skip':
      ev.preventDefault();
      if (!timer) return;
      var seg = timer.plan.segs[timer.seg];
      if (!seg) return;
      timer.elapsed = Math.min(timer.plan.total, seg.end);
      timer.from = timer.elapsed;
      timer.at = performance.now();
      timer.warned = false;
      timerPaint();
      if (timer.elapsed >= timer.plan.total) {
        timerFinish();
      }
      return;

    case 'edit':
      ev.preventDefault();
      openRecipeForm(recipeById(id));
      return;

    case 'duplicate':
      ev.preventDefault();
      closeMenu();
      var src = recipeById(id);
      if (!src) return;
      var copy = JSON.parse(JSON.stringify(src));
      copy.id = uid('rec');
      copy.name = (titleOf(src)) + ' (copy)';
      copy.createdAt = copy.updatedAt = Date.now();
      copy.fav = false;
      state.recipes.push(copy);
      save();
      location.hash = '#/r/' + encodeURIComponent(copy.id);
      toast(t('Duplicated — edit away.'));
      return;

    case 'delete':
      ev.preventDefault();
      closeMenu();
      // Deleted at once, with Undo in the toast for a few seconds instead of
      // a confirmation first: the safer path is the one you can take back.
      var dr = recipeById(id);
      if (!dr) return;
      var at = state.recipes.indexOf(dr);
      state.recipes.splice(at, 1);
      save();
      location.hash = '#/';
      render();
      toast(t('Recipe deleted.'), {
        label: t('Undo'),
        run: function () {
          if (recipeById(dr.id)) return;
          state.recipes.splice(Math.min(at, state.recipes.length), 0, dr);
          save();
          location.hash = '#/r/' + encodeURIComponent(dr.id);
          render();
        }
      });
      return;

    case 'dose-step':
      ev.preventDefault();
      var dr = recipeById(doseView.id);
      if (dr && scalable(dr)) {
        var cur = doseView.dose != null ? doseView.dose : Number(dr.dose);
        var next = Math.max(1, Math.round(cur + Number(btn.getAttribute('data-d'))));
        doseView.dose = next === Number(dr.dose) ? null : next;
        renderDetail(dr.id, true);
      }
      return;

    case 'dose-reset':
      ev.preventDefault();
      doseView.dose = null;
      if (doseView.id) renderDetail(doseView.id, true);
      return;

    case 'pick-kind':
      ev.preventDefault();
      var kindFrom = lensPos(document.querySelector('.ktabs'));
      var kindScroll = (document.querySelector('.ktabs') || {}).scrollLeft || 0;
      filters.kind = btn.getAttribute('data-kind') || '';
      renderHome();
      var kt = document.querySelector('.ktabs');
      if (kt) { kt.scrollLeft = kindScroll; tabsLens(kt, kindFrom); }
      return;

    case 'clear-filters':
      filters.q = ''; filters.coffee = ''; filters.roaster = ''; filters.grinder = '';
      filters.method = ''; filters.style = ''; filters.fav = false; filters.kind = '';
      openCombo = null; comboQuery = '';
      render();
      return;

    case 'toggle-fav-filter':
      filters.fav = !filters.fav;
      render();
      return;

    case 'combo-toggle':
      openCombo = openCombo === type ? null : type;
      comboQuery = '';
      repaintFilters();
      if (openCombo) { var cf = document.getElementById('f-combo-' + openCombo); if (cf) cf.focus(); }
      return;

    case 'combo-clear':
      comboQuery = '';
      repaintFilters();
      var cc = document.getElementById('f-combo-' + openCombo);
      if (cc) cc.focus();
      return;

    case 'combo-pick':
      filterTarget[type] = id;
      openCombo = null;
      comboQuery = '';
      repaintFilters();
      return;

    case 'filters-open':
      ev.preventDefault();
      openFilters();
      return;

    case 'filters-clear-draft':
      ev.preventDefault();
      if (top && top.draft) {
        top.draft.coffee = top.draft.roaster = top.draft.grinder = '';
        top.draft.method = top.draft.style = '';
        top.draft.fav = false;
        top.draft.sort = 'new';
        renderModals();
      }
      return;

    case 'filters-toggle-fav':
      ev.preventDefault();
      if (top && top.draft) { top.draft.fav = !top.draft.fav; renderModals(); }
      return;

    case 'filters-apply':
      ev.preventDefault();
      if (top && top.draft) {
        // q stays live from the home search field and is never part of
        // the draft, so it is deliberately not copied back.
        ['coffee', 'roaster', 'grinder', 'method', 'style', 'fav', 'sort'].forEach(function (k) {
          filters[k] = top.draft[k];
        });
      }
      closeModal();
      renderHome();
      return;

    case 'sign-in':
      ev.preventDefault();
      window.Brew.signIn().catch(function (err) {
        if (err && err.code === 'auth/popup-blocked') {
          toast('Your browser blocked the sign-in popup — allow popups for this site and try again.');
        } else if (err && err.code === 'auth/popup-closed-by-user') {
          // They closed it themselves — no need to show an error.
        } else {
          toast(t('Could not sign in') + (err && err.code ? ' (' + err.code + ')' : '') + '.');
        }
      });
      return;

    case 'sign-out':
      ev.preventDefault();
      if (unsubscribeLibrary) { unsubscribeLibrary(); unsubscribeLibrary = null; }
      window.Brew.signOutUser();
      return;

    /* --- modal actions --- */
    case 'close-modal': ev.preventDefault(); closeModal(); return;

    case 'confirm-danger':
      ev.preventDefault();
      if (top && top._onConfirm) top._onConfirm();
      return;

    case 'style-step-add':
      top.capture();
      if (!top.draft.steps) top.draft.steps = [];
      top.draft.steps.push({ t: '', label: '', water: '' });
      repaintStyleSteps(top);
      focusLastStep(top, '.stepbuild-row');
      return;

    case 'style-step-del':
      top.capture();
      top.draft.steps.splice(Number(btn.getAttribute('data-i')), 1);
      if (!top.draft.steps.length) top.draft.steps.push({ t: '', label: '', water: '' });
      repaintStyleSteps(top);
      return;

    case 'style-step-move':
      top.capture();
      var mFrom = Number(btn.getAttribute('data-i'));
      var mTo = mFrom + Number(btn.getAttribute('data-dir'));
      var mArr = top.draft.steps;
      if (mTo < 0 || mTo >= mArr.length) return;
      var moved = mArr[mFrom];
      mArr[mFrom] = mArr[mTo];
      mArr[mTo] = moved;
      repaintStyleSteps(top);
      // Keep the moved step's arrow under the finger, so a step can be
      // walked up or down with repeated taps.
      var mBtn = top.el && top.el.querySelector('.stepbuild-row[data-i="' + mTo + '"] [data-action="style-step-move"][data-dir="' + btn.getAttribute('data-dir') + '"]');
      if (mBtn && !mBtn.disabled) mBtn.focus();
      return;

    case 'rank-tab':
      ev.preventDefault();
      var rkFrom = lensPos(document.querySelector('.rk-tabs'));
      rankTab = btn.getAttribute('data-tab') || 'coffee';
      renderRanking(true);
      tabsLens(document.querySelector('.rk-tabs'), rkFrom);
      return;

    case 'dial-taste':
      ev.preventDefault();
      var dr2 = timer && recipeById(timer.id);
      if (!dr2) return;
      recordTaste(dr2, btn.getAttribute('data-v'));
      timerDialPaint();
      return;

    case 'rate-recipe':
      ev.preventDefault();
      var rr = recipeById(id);
      if (rr) {
        // Tapping the score you already have clears it, so a mis-tap is
        // undoable with the same control that made it.
        var want = Number(btn.getAttribute('data-v')) || 0;
        rr.rating = rr.rating === want ? 0 : want;
        save();
        render();
        timerRatePaint();
      }
      return;

    case 'rate':
      top.capture();
      var v = Number(btn.getAttribute('data-v'));
      top.draft.rating = top.draft.rating === v ? 0 : v;
      renderModals();
      return;

    // A crumb pointing back at the app leaves every open page, so it has to
    // clear the stack one at a time — each page may guard its own close, and
    // a form with unsaved work still gets to ask.
    case 'crumb-home':
      ev.preventDefault();
      var goTo = btn.getAttribute('data-hash') || '#/';
      while (stack.length) {
        var before = stack.length;
        closeModal();
        if (stack.length === before) return;   // a page refused to close
      }
      if (location.hash !== goTo) location.hash = goTo;
      else render();
      return;

    case 'crumb-back':
      ev.preventDefault();
      var toDepth = parseInt(btn.getAttribute('data-depth'), 10);
      while (stack.length - 1 > toDepth) {
        var was = stack.length;
        closeModal();
        if (stack.length === was) return;
      }
      return;

    case 'save-recipe': saveRecipe(top); return;
    case 'save-entity': saveEntity(top); return;

    // Capture first: the scan and its review both re-render the form, and
    // anything already typed has to survive that round trip.
    case 'scan-label':
      if (top && top.capture) top.capture();
      startLabelScan(top);
      return;
    case 'apply-scan':
      if (top && top.applyScan) top.applyScan();
      return;
    case 'scan-crop-read':
      if (top && top.finish) top.finish(true);
      return;
    case 'scan-crop-whole':
      if (top && top.finish) top.finish(false);
      return;
    case 'scan-pick':
      if (top && top.pick) top.pick(btn.getAttribute('data-k'));
      return;
    case 'scan-line':
      if (top && top.putLine) top.putLine(Number(btn.getAttribute('data-i')));
      return;


    case 'quick-add':
      openEntityForm(type, null, function (newId) {
        var parent = stack[stack.length - 1];
        if (parent && parent.draft) parent.draft[ENTITIES[type].ref] = newId;
      }, null);
      return;

    case 'lib-tab':
      var libFrom = lensPos(document.getElementById('libTabs'));
      libraryTab = type; paintLibraryTab();
      tabsLens(document.getElementById('libTabs'), libFrom);
      return;
    case 'lib-add': openEntityForm(type, null, null); return;
    case 'lib-scan':
      openEntityForm('coffee', null, null);
      startLabelScan(stack[stack.length - 1]);
      return;
    case 'lib-clear-search':
      libraryQuery = '';
      var libQ = document.getElementById('libQ');
      if (libQ) libQ.value = '';
      paintLibraryList();
      if (libQ) libQ.focus();
      return;
    case 'lib-edit': openEntityForm(type, findIn(type, id), null); return;
    case 'lib-del': deleteEntity(type, id); return;

    /* --- data --- */
    case 'export': exportData(); return;
    case 'import': document.getElementById('importFile').click(); return;
    case 'reset': resetAll(); return;

    case 'back-to-top':
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
  }
});

document.addEventListener('input', function (ev) {
  if (ev.target.id === 'libQ') {
    libraryQuery = ev.target.value;
    paintLibraryList();
    return;
  }
  if (ev.target.id === 'q') {
    filters.q = ev.target.value;
    var pos = ev.target.selectionStart;
    renderHome();
    var again = document.getElementById('q');
    if (again) { again.focus(); again.setSelectionRange(pos, pos); }
    return;
  }
  if (ev.target.id && ev.target.id.indexOf('f-combo-') === 0) {
    // Typing filters the option list live, same as the search field —
    // the value itself only ever gets set by picking an option.
    openCombo = ev.target.id.slice('f-combo-'.length);
    comboQuery = ev.target.value;
    var mpos = ev.target.selectionStart;
    repaintFilters();
    var mAgain = document.getElementById('f-combo-' + openCombo);
    if (mAgain) { mAgain.focus(); mAgain.setSelectionRange(mpos, mpos); }
  }
});

// Focusing a field opens its list — starting from a blank query, same as
// Cupform's Combobox, so the full option set is there to browse.
document.addEventListener('focusin', function (ev) {
  if (!ev.target.id || ev.target.id.indexOf('f-combo-') !== 0) return;
  var type = ev.target.id.slice('f-combo-'.length);
  if (openCombo === type) return;
  openCombo = type;
  comboQuery = '';
  repaintFilters();
  var mf = document.getElementById('f-combo-' + type);
  if (mf) mf.focus();
});

// Clicking anywhere outside the open combobox closes it, same as the
// account and detail overflow menus.
document.addEventListener('click', function (ev) {
  if (!openCombo) return;
  if (ev.target.closest('.combo')) return;
  openCombo = null;
  comboQuery = '';
  repaintFilters();
});

document.addEventListener('change', function (ev) {
  var f = ev.target.getAttribute && ev.target.getAttribute('data-filter');
  if (!f) return;
  if (f === 'sort') filterTarget.sort = ev.target.value;
  else filterTarget[f] = ev.target.value;
  repaintFilters();
});

document.addEventListener('keydown', function (ev) {
  if (ev.key === 'Escape' && openCombo) {
    openCombo = null;
    comboQuery = '';
    repaintFilters();
    return;
  }
  if (ev.key === 'Escape' && stack.length) { closeModal(); return; }
  if (ev.key === 'Enter' && (ev.metaKey || ev.ctrlKey) && stack.length) {
    var top = stack[stack.length - 1];
    if (top.draft && top.type) saveEntity(top);
    else if (top.draft) saveRecipe(top);
  }
});

document.getElementById('importFile').addEventListener('change', function (ev) {
  if (ev.target.files && ev.target.files[0]) importData(ev.target.files[0]);
  ev.target.value = '';
});

window.addEventListener('hashchange', render);

// Floating back-to-top button — appears once you've scrolled past roughly
// one screen's worth of content.
(function () {
  var btn = document.getElementById('backToTop');
  if (!btn) return;
  var visible = false;
  function sync() {
    var shouldShow = window.scrollY > window.innerHeight * 0.6;
    if (shouldShow === visible) return;
    visible = shouldShow;
    btn.classList.toggle('show', shouldShow);
  }
  window.addEventListener('scroll', sync, { passive: true });
  sync();
})();

/* ---------------------------------------------------------
   14. Boot — wait for Firebase auth before showing anything.
   --------------------------------------------------------- */

// Local design/layout preview, no Google sign-in, no Firestore involved.
// Gated on BOTH conditions so it can never fire on the deployed site even
// if someone appends ?preview there: must be localhost/127.0.0.1 AND the
// query flag must be present. Edits work (favouriting, adding recipes,
// etc.) but save() no-ops since currentUser stays null — nothing persists,
// a reload always comes back to the clean starter library.
// Private addresses count as local too, so the app can be opened on a
// phone over the Wi-Fi it shares with the machine serving it — a camera
// feature proves very little tested on a desktop browser. Still gated on
// ?preview as well as the address, and no public host matches either
// half: the live site is a github.io name, never a private IP.
function isLocalPreview() {
  var host = location.hostname;
  // .local is reserved for mDNS and can't be registered publicly, so
  // matching its suffix is safe.
  var local = host === 'localhost' || host === '' || /\.local$/i.test(host);
  if (!local) {
    // Must be a complete IPv4 literal. Anchoring only the prefix would let
    // an ordinary registrable name — "10.evil.com", "192.168.1.19.evil.com"
    // — pose as a LAN address and open preview mode on a public site.
    var m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
    if (m) {
      var a = +m[1], b = +m[2];
      local = a === 127 ||                          // loopback
        a === 10 ||                                 // 10.0.0.0/8
        (a === 192 && b === 168) ||                 // 192.168.0.0/16
        (a === 172 && b >= 16 && b <= 31) ||        // 172.16.0.0/12
        (a === 169 && b === 254);                   // link-local
    }
  }
  return local && new URLSearchParams(location.search).has('preview');
}

/* Publishes --kb (pixels hidden behind the keyboard) and --vv-top (how far
   the browser scrolled the visual viewport) so sheets can sit above the
   keyboard. iOS doesn't shrink the layout viewport for a keyboard — vh and
   dvh both stay at full height and the keyboard is simply drawn over the
   page — so a sheet measured in dvh buries its Save button underneath it.

   These are published as padding on the overlay rather than as its height:
   the scrim has to keep covering the whole viewport, including the strip
   behind the keyboard, or dismissing the keyboard reveals an unpainted gap.
   No-ops without the API, where both fall back to 0 and nothing changes. */
function trackVisualViewport() {
  var vv = window.visualViewport;
  if (!vv) return;
  var root = document.documentElement;
  var apply = function () {
    // How much of the layout viewport something (almost always the keyboard)
    // is covering at the bottom. 0 with no keyboard up.
    var covered = window.innerHeight - vv.height - vv.offsetTop;
    root.style.setProperty('--kb', Math.max(0, Math.round(covered)) + 'px');
    root.style.setProperty('--vv-top', Math.round(vv.offsetTop) + 'px');
  };
  vv.addEventListener('resize', apply);
  vv.addEventListener('scroll', apply);
  apply();
}

function boot() {
  if (isLocalPreview()) {
    state = normalizeLibrary(seed());
    authPhase = 'ready';
    render();
    return;
  }

  if (!window.Brew) {
    authPhase = 'error';
    render();
    return;
  }

  // The skeleton, while Firebase says who is signed in.
  render();

  window.Brew.onAuthChange(function (user) {
    if (unsubscribeLibrary) { unsubscribeLibrary(); unsubscribeLibrary = null; }

    adminUnwatch();
    if (!user) {
      adminRole = null;
      admin.data = null;
      currentUser = null;
      state = null;
      authPhase = 'signedOut';
      render();
      return;
    }

    currentUser = user;
    authPhase = 'ready';
    adminRole = null;
    admin = { data: null, error: '', unsub: null, logged: {} };   // a new account starts clean
    if (window.Brew.touchProfile) window.Brew.touchProfile(user);
    if (window.Brew.getAdminRole) window.Brew.getAdminRole(user.uid).then(function (role) {
      if (currentUser !== user) return;
      adminRole = role;
      if (location.hash === '#/account' || onAdminPage()) render();
    });
    // The skeleton again while this account's library arrives (state is
    // still empty), unless a library is already on screen.
    if (!state) render();
    window.Brew.loadLibrary(user.uid).then(function (data) {
      var needsSeed = !data || (data.pristine && data.seedVersion !== SEED_VERSION);
      var ready = needsSeed ? initialLibraryFor(user) : Promise.resolve(data);
      return ready.then(function (lib) {
        state = normalizeLibrary(lib);
        if (needsSeed) window.Brew.saveLibrary(user.uid, state);
        else if (libraryMigrated) save({ keepPristine: true });
        render();
      });
    }).then(function () {
      // Live sync: any change (from this device or another) re-renders.
      unsubscribeLibrary = window.Brew.subscribeLibrary(user.uid, function (remote) {
        state = normalizeLibrary(remote);
        render();
      });
    }).catch(function (err) {
      // Loading, or moving an old library to per-item storage, failed.
      // Nothing was lost — the old document stays until a move completes —
      // so a reload simply tries again.
      console.error('Library load failed', err);
      if (currentUser !== user) return;
      authPhase = 'error';
      render();
    });
  });
}

/* Coming back to a hidden page: restart the paint loop rAF abandoned, and
   resync immediately rather than waiting up to a quarter second, so the
   clock is already correct by the time it is looked at. */
document.addEventListener('visibilitychange', function () {
  if (document.hidden || !timer || !timer.running) return;
  timerTick();
  cancelAnimationFrame(timer.raf);
  timer.raf = requestAnimationFrame(timerFrame);
});

document.documentElement.setAttribute('lang', LANG);
translateMarkup();
trackVisualViewport();
boot();

// The carousel's dots follow whichever slide is nearest the left edge.
document.addEventListener('scroll', function (ev) {
  var c = ev.target;
  if (!c || c.id !== 'homeCarousel') return;
  var slide = c.querySelector('.slide');
  if (!slide) return;
  var i = Math.round(c.scrollLeft / (slide.offsetWidth + 12));
  var dots = document.querySelectorAll('.carousel-dots .dot');
  for (var k = 0; k < dots.length; k++) dots[k].classList.toggle('on', k === i);
}, true);

// The bar changes height on rotation and disappears entirely when the
// layout crosses into the sidebar breakpoint.
window.addEventListener('resize', measureNav);
window.addEventListener('orientationchange', measureNav);

})();
