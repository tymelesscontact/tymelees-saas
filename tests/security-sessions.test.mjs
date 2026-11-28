import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

// Exécute les gestionnaires réels sans réseau ni accès à une base distante.
function charger(fichier, { session, erreurInsertion = null } = {}) {
  const cookies = [];
  const sb = {
    auth: { getUser: async () => ({ data: { user: { id: 'user-a' } } }) },
    from(table) {
      const filtres = [];
      let insertion = false;
      const requete = {
        select() { return this; },
        eq(champ, valeur) { filtres.push([champ, valeur]); return this; },
        insert() { insertion = true; return this; },
        maybeSingle() { return this; },
        then(resolve, reject) {
          let data = null;
          if (table === 'tenant_membres') data = [{ tenant_id: 'tenant-a' }];
          if (table === 'tenants') data = { deux_fa_actif: false };
          if (table === 'sessions_actives' && session && filtres.every(([k, v]) => session[k] === v)) data = session;
          return Promise.resolve({ data, error: insertion ? erreurInsertion : null }).then(resolve, reject);
        },
      };
      return requete;
    },
  };
  const NextResponse = {
    json: (body, options = {}) => ({ body, status: options.status || 200, cookies: { set: (...args) => cookies.push(args) } }),
    next: () => ({ status: 200 }),
    redirect: () => ({ status: 307 }),
  };
  const sandboxModule = { exports: {} };
  const code = ts.transpileModule(readFileSync(new URL('../' + fichier, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  vm.runInNewContext(code, {
    module: sandboxModule, exports: sandboxModule.exports, URL, console, process: { env: {} },
    require(id) {
      if (id === 'next/server') return { NextResponse };
      if (id === '@supabase/supabase-js') return { createClient: () => sb };
      if (id.endsWith('/deuxFa')) return { verifierJeton2FA: async () => false };
      if (id.endsWith('/supabaseServer')) return { getTenantIdFromRequest: async () => 'tenant-a' };
      if (id.endsWith('/permissions')) return { estAutoriseGererEquipe: async () => false };
      if (id === 'crypto') return { randomUUID };
      throw new Error('Dépendance inattendue : ' + id);
    },
  }, { filename: fichier });
  return { api: sandboxModule.exports, cookies };
}

function requete(sessionId = 'session-a') {
  const values = { 'sb-access-token': 'access-a', session_id: sessionId };
  return {
    url: 'https://test.invalid/api/clients', nextUrl: new URL('https://test.invalid/api/clients'), method: 'GET',
    cookies: { get: key => values[key] ? { value: values[key] } : undefined },
    headers: { get: () => null }, json: async () => ({ action: 'creer' }),
  };
}

for (const [nom, session, attendu] of [
  ['accepte la session active du bon utilisateur', { session_token: 'session-a', user_id: 'user-a', revoquee: false }, 200],
  ['refuse la session active d’un autre utilisateur', { session_token: 'session-a', user_id: 'user-b', revoquee: false }, 401],
  ['refuse une session révoquée', { session_token: 'session-a', user_id: 'user-a', revoquee: true }, 401],
  ['refuse une session inconnue', undefined, 401],
]) {
  test(nom, async () => {
    const { api } = charger('proxy.ts', { session });
    assert.equal((await api.proxy(requete())).status, attendu);
  });
}

test('refuse une requête sans cookie de session', async () => {
  const { api } = charger('proxy.ts');
  assert.equal((await api.proxy(requete(null))).status, 401);
});

test('ne pose aucun cookie si la création en base échoue', async () => {
  const { api, cookies } = charger('app/api/sessions/route.ts', { erreurInsertion: { message: 'échec simulé' } });
  const response = await api.POST(requete());
  assert.equal(response.status, 500);
  assert.equal(response.body.success, false);
  assert.equal(cookies.length, 0);
});

test('pose un cookie sécurisé après une création réussie', async () => {
  const { api, cookies } = charger('app/api/sessions/route.ts');
  assert.equal((await api.POST(requete())).status, 200);
  assert.equal(cookies[0][0], 'session_id');
  assert.equal(cookies[0][2].httpOnly, true);
  assert.equal(cookies[0][2].secure, true);
});

for (const [avec2FA, statutSession, redirectionAttendue] of [[false, 500, false], [true, 500, false], [false, 200, true], [true, 200, true]]) {
  test(`connexion ${avec2FA ? 'avec' : 'sans'} 2FA, création session HTTP ${statutSession}`, async () => {
    const boutons = [];
    const redirections = [];
    const erreurs = [];
    const valeurs = ['audit@example.invalid', 'mot-de-passe-test', false, '', false, avec2FA, '/mon-espace', 'user-a', '123456'];
    let index = 0;
    const element = (type, props) => {
      if (type === 'button' && props.className === 'btn') boutons.push(props);
      return { type, props };
    };
    const sandboxModule = { exports: {} };
    const code = ts.transpileModule(readFileSync(new URL('../app/login/page.tsx', import.meta.url), 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX },
    }).outputText;
    vm.runInNewContext(code, {
      module: sandboxModule, exports: sandboxModule.exports, process: { env: {} },
      window: { location: { replace: cible => redirections.push(cible) } },
      fetch: async url => {
        if (url === '/api/session') return { ok: true };
        if (url === '/api/whoami') return { json: async () => ({}) };
        if (url === '/api/2fa') return { json: async () => ({ success: true }) };
        if (url === '/api/sessions') return { ok: statutSession === 200 };
        throw new Error('Requête inattendue : ' + url);
      },
      require(id) {
        if (id === 'react/jsx-runtime') return { jsx: element, jsxs: element };
        if (id === 'react') return { useState: initial => {
          const i = index++;
          return [i < valeurs.length ? valeurs[i] : initial, value => { if (i === 3) erreurs.push(value); }];
        } };
        if (id === '@supabase/supabase-js') return { createClient: () => ({ auth: { signInWithPassword: async () => ({ data: { session: { access_token: 'mock-access' }, user: { id: 'user-a' } } }) } }) };
        throw new Error('Dépendance inattendue : ' + id);
      },
    });
    sandboxModule.exports.default();
    await boutons[0].onClick();
    assert.equal(redirections.length > 0, redirectionAttendue);
    if (!redirectionAttendue) assert.equal(erreurs.at(-1), 'Erreur de connexion');
  });
}
