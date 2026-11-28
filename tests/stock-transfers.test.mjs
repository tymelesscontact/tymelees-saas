import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

function preparer(erreurEmplacements = false) {
  const tables = {
    stock: [{ id: 'article-a', tenant_id: 'tenant-a', qte: 14, quantite: 14, min: 0 }],
    emplacements: [{ id: 'source-a', tenant_id: 'tenant-a' }, { id: 'destination-a', tenant_id: 'tenant-a' }, { id: 'autre-entreprise', tenant_id: 'tenant-b' }],
    stock_niveaux: [
      { id: 'niveau-a', tenant_id: 'tenant-a', article_id: 'article-a', emplacement_id: 'source-a', lot_id: null, quantite: 10 },
      { id: 'niveau-b', tenant_id: 'tenant-a', article_id: 'article-a', emplacement_id: 'destination-a', lot_id: null, quantite: 4 },
    ],
    mouvements_stock: [],
  };
  const ecritures = [];
  const sb = { from(table) {
    const filtres = [];
    let operation = 'select'; let valeur; let unique = false;
    const q = {
      select() { return this; },
      eq(k, v) { filtres.push(row => row[k] === v); return this; },
      is(k, v) { return this.eq(k, v); },
      in(k, values) { filtres.push(row => values.includes(row[k])); return this; },
      maybeSingle() { unique = true; return this; },
      single() { unique = true; return this; },
      update(v) { operation = 'update'; valeur = v; return this; },
      insert(v) { operation = 'insert'; valeur = v; return this; },
      then(resolve, reject) {
        if (table === 'emplacements' && erreurEmplacements) {
          return Promise.resolve({ data: null, error: { message: 'échec simulé' } }).then(resolve, reject);
        }
        const rows = tables[table] || [];
        let selection = rows.filter(row => filtres.every(f => f(row)));
        if (operation === 'update') {
          ecritures.push(table); selection.forEach(row => Object.assign(row, valeur));
        } else if (operation === 'insert') {
          ecritures.push(table); const row = { id: 'nouveau', ...valeur }; rows.push(row); selection = [row];
        }
        return Promise.resolve({ data: unique ? selection[0] || null : selection, error: null }).then(resolve, reject);
      },
    };
    return q;
  } };
  const sandboxModule = { exports: {} };
  const code = ts.transpileModule(readFileSync(new URL('../app/api/stock/route.ts', import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  vm.runInNewContext(code, {
    module: sandboxModule, exports: sandboxModule.exports, process: { env: {} }, URL, console,
    require(id) {
      if (id === 'next/server') return { NextResponse: { json: (body, options = {}) => ({ body, status: options.status || 200 }) } };
      if (id === '@supabase/supabase-js') return { createClient: () => sb };
      if (id.endsWith('/supabaseServer')) return { getTenantIdFromRequest: async () => 'tenant-a', verifierAccesModule: async () => ({ ok: true }) };
      throw new Error('Dépendance inattendue : ' + id);
    },
  });
  return { tables, ecritures, envoyer: body => sandboxModule.exports.POST({ json: async () => ({ action: 'transfert', article_id: 'article-a', emplacement_id: 'source-a', quantite: 3, ...body }) }) };
}

for (const [nom, valeurs, statut] of [
  ['destination manquante', {}, 400],
  ['destination inconnue', { emplacement_destination_id: 'absent' }, 404],
  ['destination d’une autre entreprise', { emplacement_destination_id: 'autre-entreprise' }, 404],
  ['source d’une autre entreprise', { emplacement_id: 'autre-entreprise', emplacement_destination_id: 'destination-a' }, 404],
]) {
  test(`refuse sans écriture : ${nom}`, async () => {
    const { envoyer, tables, ecritures } = preparer();
    assert.equal((await envoyer(valeurs)).status, statut);
    assert.equal(tables.stock_niveaux[0].quantite, 10);
    assert.equal(tables.stock_niveaux[1].quantite, 4);
    assert.equal(ecritures.length, 0);
  });
}

test('refuse sans écriture si la vérification des emplacements échoue', async () => {
  const { envoyer, ecritures } = preparer(true);
  assert.equal((await envoyer({ emplacement_destination_id: 'destination-a' })).status, 500);
  assert.equal(ecritures.length, 0);
});

for (const action of ['transfert', 'mouvement']) {
  test(`${action} valide : conserve le total et écrit l’historique`, async () => {
    const { envoyer, tables } = preparer();
    assert.equal((await envoyer({ action, type: 'transfert', emplacement_destination_id: 'destination-a' })).status, 200);
    assert.equal(tables.stock_niveaux[0].quantite, 7);
    assert.equal(tables.stock_niveaux[1].quantite, 7);
    assert.equal(tables.stock[0].qte, 14);
    assert.equal(tables.mouvements_stock.length, 1);
  });
}
