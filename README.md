# Painel de Pools

Extensão do GNOME Shell (46) que mostra na barra superior as taxas a coletar das
suas posições de liquidez, com um resumo (valor, ganho 24h, APR, rendimento
projetado e alocação por pool) e um cartão por posição (faixa de preço, situação,
composição, pendentes e ganho 24h). Em português, inglês e espanhol.

*GNOME Shell extension (46) that shows the uncollected fees of your liquidity
positions in the top bar, with a summary and one card per position. Available in
English, Portuguese and Spanish.*

## Fonte dos dados

Escolhida em Configurações:

- **Uniswap v3**, lida direto da blockchain por servidores RPC públicos da
  PublicNode, em Ethereum, Arbitrum, Base, Optimism, Polygon, Avalanche e BNB
  Chain. As taxas a coletar vêm da simulação de `collect()` (`eth_call`, sem
  transação). Cotação em dólar pela API da Binance.
- **Krystal**, pela API pública da Krystal (várias redes e protocolos).

## Privacidade

O endereço da carteira que você informar é enviado aos servidores RPC da
PublicNode (publicnode.com) ou à API da Krystal; os símbolos dos tokens são
enviados à API da Binance. Nada é assinado nem enviado em seu nome. O
histórico usado nos gráficos e o cache das posições ficam só no seu computador,
em `~/.cache/painel-de-pools/`.

## Instalar a partir do código

```bash
./instalar.sh
```

No Wayland, saia da sessão e entre de novo para o GNOME carregar a extensão.

## Desenvolvimento

- Quando o valor da barra muda, o ícone pula: verde se subiu, amarelo se caiu
  (opção em Configurações).
- Idiomas (`i18n.js`): segue o do sistema (inglês se não houver tradução) ou o
  escolhido em Configurações.
- Testes: `gjs -m testes/testar.js`.
- Pacote para o extensions.gnome.org: `./empacotar.sh [pasta]`.

## Licença

GPL-2.0-or-later. Veja [LICENSE](LICENSE).
