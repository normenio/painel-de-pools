// SPDX-License-Identifier: GPL-2.0-or-later
import Adw from 'gi://Adw';
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {LANGUAGES, setLanguage, tr} from './i18n.js';

// Valor no schema, nome e chave da explicação.
const SOURCES = [
    ['krystal', 'Krystal', 'prefsKrystalHint'],
    ['uniswap', 'Uniswap v3', 'prefsUniswapHint'],
];

export default class PainelDePoolsPrefs extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        window._settings = settings;
        let page = null, idle = 0;
        // Ao trocar o idioma, a página é refeita já traduzida.
        const build = () => {
            setLanguage(settings.get_string('language'));
            if (page)
                window.remove(page);
            page = this._page(settings);
            window.add(page);
        };
        build();
        const id = settings.connect('changed::language', () => {
            // Espera o seletor fechar antes de trocar a página que o contém.
            idle ||= GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                idle = 0;
                build();
                return GLib.SOURCE_REMOVE;
            });
        });
        window.connect('close-request', () => {
            settings.disconnect(id);
            if (idle)
                GLib.source_remove(idle);
            return false;
        });
    }

    _page(settings) {
        const page = new Adw.PreferencesPage();

        const data = new Adw.PreferencesGroup({title: tr('prefsData')});
        const wallet = new Adw.EntryRow({title: tr('prefsWallet')});
        settings.bind('wallet', wallet, 'text', Gio.SettingsBindFlags.DEFAULT);
        data.add(wallet);

        const source = new Adw.ComboRow({
            title: tr('prefsSource'),
            model: Gtk.StringList.new(SOURCES.map(s => s[1])),
            selected: Math.max(0, SOURCES.findIndex(s => s[0] === settings.get_string('source'))),
        });
        const explain = () => (source.subtitle = tr(SOURCES[source.selected][2]));
        explain();
        source.connect('notify::selected', () => {
            settings.set_string('source', SOURCES[source.selected][0]);
            explain();
        });
        data.add(source);

        const refresh = Adw.SpinRow.new_with_range(1, 120, 1);
        refresh.title = tr('prefsRefresh');
        settings.bind('refresh-minutes', refresh, 'value', Gio.SettingsBindFlags.DEFAULT);
        data.add(refresh);

        const url = new Adw.EntryRow({title: tr('prefsDashboard')});
        settings.bind('dashboard-url', url, 'text', Gio.SettingsBindFlags.DEFAULT);
        data.add(url);
        page.add(data);

        const codes = ['auto', ...Object.keys(LANGUAGES)];
        const appearance = new Adw.PreferencesGroup({title: tr('prefsAppearance')});
        const language = new Adw.ComboRow({
            title: tr('prefsLanguage'),
            model: Gtk.StringList.new([tr('prefsSystem'), ...Object.values(LANGUAGES)]),
            selected: codes.indexOf(settings.get_string('language')),
        });
        language.connect('notify::selected', () => settings.set_string('language', codes[language.selected]));
        appearance.add(language);

        const animate = new Adw.SwitchRow({title: tr('prefsAnimate'), subtitle: tr('prefsAnimateHint')});
        settings.bind('animate', animate, 'active', Gio.SettingsBindFlags.DEFAULT);
        appearance.add(animate);
        page.add(appearance);
        return page;
    }
}
