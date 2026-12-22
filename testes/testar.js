// SPDX-License-Identifier: GPL-2.0-or-later
// gjs -m testes/testar.js → confere as traduções e os cálculos, sem rede.
import System from 'system';
import GLib from 'gi://GLib';
import * as I from '../painel-de-pools@normenio.github.io/i18n.js';
import * as S from '../painel-de-pools@normenio.github.io/stats.js';

let bad = 0;
const eq = (name, got, want) => {
    const ok = JSON.stringify(got) === JSON.stringify(want);
    bad += !ok;
    print(`${ok ? 'ok   ' : 'FALHA'} ${name}${ok ? '' : `: ${JSON.stringify(got)} ≠ ${JSON.stringify(want)}`}`);
};
const DIR = GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0]);
const read = f => new TextDecoder().decode(
    GLib.file_get_contents(`${DIR}/../painel-de-pools@normenio.github.io/${f}`)[1]);

// Traduções: mesmas chaves e mesmos campos em todos os idiomas.
const keys = Object.keys(I.STRINGS.pt);
const vars = t => (t.match(/\{\w+\}/g) ?? []).sort();
for (const lang of Object.keys(I.LANGUAGES)) {
    eq(`${lang}: mesmas chaves`, Object.keys(I.STRINGS[lang]), keys);
    eq(`${lang}: mesmos campos`, keys.filter(k =>
        JSON.stringify(vars(I.STRINGS[lang][k] ?? '')) !== JSON.stringify(vars(I.STRINGS.pt[k]))), []);
}
const schema = read('schemas/org.gnome.shell.extensions.painel-de-pools.gschema.xml');
eq('idiomas no schema', Object.keys(I.LANGUAGES).filter(l => !schema.includes(`<choice value="${l}"/>`)), []);

// Toda chave usada no código existe, e nenhuma sobra.
const code = ['extension.js', 'prefs.js', 'uniswap.js'].map(read).join('\n');
const used = new Set([...code.matchAll(/\btr\('(\w+)'/g)].map(m => m[1]));
eq('chaves usadas existem', [...used].filter(k => !keys.includes(k)), []);
eq('chaves sem uso', keys.filter(k => !code.includes(`'${k}'`)), []);

// Escolha do idioma.
eq('sistema em pt_BR', I.pickLanguage('auto', ['pt_BR.UTF-8', 'pt_BR', 'pt', 'C']), {lang: 'pt', locale: 'pt-BR'});
eq('sistema em francês cai no inglês', I.pickLanguage('auto', ['fr_FR', 'fr', 'C']), {lang: 'en', locale: 'en'});
eq('idioma escolhido', I.pickLanguage('es', ['pt_BR']), {lang: 'es', locale: 'es'});
I.setLanguage('en');
eq('preenche os campos', I.tr('updated', {source: 'Krystal', time: '10:00'}), 'Krystal · updated at 10:00');

// Ganho: soma das subidas; a queda da coleta não conta.
const pts = [1, 2, 3, 0, 1].map((f, i) => ({t: i * 1000, f}));
eq('ganho ignora a coleta', S.gain(pts, 0, 4000, p => p.f), 3);

print(bad ? `\n${bad} falha(s)` : '\nTudo certo');
System.exit(bad ? 1 : 0);
