// SPDX-License-Identifier: GPL-2.0-or-later
import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

const SOURCES = [
    ['krystal', 'Krystal', 'API pública da Krystal: várias redes e protocolos, já em dólar.'],
    ['uniswap', 'Uniswap v3', 'Direto da blockchain, em todas as redes suportadas; cotação pela Binance.'],
];

export default class PainelDePoolsPrefs extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const page = new Adw.PreferencesPage();

        const group = new Adw.PreferencesGroup({
            title: 'Painel de Pools',
            description: 'Taxas a coletar das posições abertas.',
        });

        const wallet = new Adw.EntryRow({title: 'Endereço da carteira (0x…)'});
        settings.bind('wallet', wallet, 'text', Gio.SettingsBindFlags.DEFAULT);
        group.add(wallet);

        const source = new Adw.ComboRow({
            title: 'Fonte dos dados',
            model: Gtk.StringList.new(SOURCES.map(s => s[1])),
        });
        const syncSource = () => {
            const i = Math.max(0, SOURCES.findIndex(s => s[0] === settings.get_string('source')));
            if (source.selected !== i)
                source.selected = i;
            source.subtitle = SOURCES[i][2];
        };
        syncSource();
        source.connect('notify::selected', () => {
            settings.set_string('source', SOURCES[source.selected][0]);
        });
        const ids = [settings.connect('changed::source', syncSource)];
        group.add(source);

        const refresh = Adw.SpinRow.new_with_range(1, 120, 1);
        refresh.title = 'Atualizar a cada (minutos)';
        settings.bind('refresh-minutes', refresh, 'value', Gio.SettingsBindFlags.DEFAULT);
        group.add(refresh);

        const url = new Adw.EntryRow({title: 'Endereço do painel (item "Abrir painel")'});
        settings.bind('dashboard-url', url, 'text', Gio.SettingsBindFlags.DEFAULT);
        group.add(url);

        page.add(group);

        window.connect('close-request', () => ids.forEach(id => settings.disconnect(id)));

        window.add(page);
    }
}
