# EZhost

Hospeda teus sites direto do PC, com HTTPS e sem abrir porta no roteador. Faz parte da família **EZ**, junto com o [EZmysql](https://github.com/CaioDamascenoLK/EZmysql).

## O que ele faz

- **Escolhe a pasta e pronto**: ele descobre sozinho se é site estático, Node.js ou PHP
- **Na internet com um clique**: usa o túnel rápido da Cloudflare e te dá um link `https://xxx.trycloudflare.com`. O PC abre a conexão *pra fora*, então não precisa abrir porta, funciona até atrás de dois roteadores, e teu IP fica escondido
- **Node sem instalar Node**: o EZhost já vem com ele dentro
- **PHP sem instalar PHP**: no Windows ele baixa o PHP 8.4 sozinho (só quando tu tiver um site PHP)
- **Banco com o EZmysql**: "Conectar" cria um banco e um usuário só daquele site e entrega `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME` e `DATABASE_URL` pro código. O site não enxerga os outros bancos
- **Ligar sozinho** quando o app abre, e ir pra internet sozinho quando liga

## Segurança

- Tudo escuta só em `127.0.0.1`. A internet só chega pelo túnel
- O servidor estático e o do PHP **nunca entregam** arquivos escondidos (`.env`, `.git`...), `.sql`, `.ini`, `.log`, chaves, `node_modules`, `vendor` nem `composer.json`
- Bloqueia tentativas de sair da pasta (`../`, `%2f`) e atalhos que apontam pra fora dela
- Cabeçalhos de segurança (`nosniff`, `X-Frame-Options`, `Referrer-Policy`) e a versão do PHP fica escondida

## Pro teu código

Node: escuta na porta que o EZhost passa.

```js
app.listen(process.env.PORT);
const db = mysql.createPool(process.env.DATABASE_URL); // se conectou banco
```

PHP: pega o banco com `getenv('DB_HOST')`, `getenv('DB_NAME')` etc. Se tiver pasta `public/` com `index.php` (Laravel e cia), ele usa ela, e URL bonita vai pro `index.php`.

## Rodando

```bash
npm install
npm start
```

## Testes

```bash
npm test
```

Sobe sites de verdade dos 3 tipos, tenta roubar `.env` e sair da pasta de vários jeitos, testa o túnel com um cloudflared falso e, se o EZmysql estiver do lado (`../ezmysql`), testa a integração com banco de verdade.

## Lançar versão nova

É só mudar o `version` no `package.json` e dar push no `main`. O robô testa e, se for versão nova, gera o `EZhost-Setup-x.y.z.exe` e publica sozinho.

## Em breve

- Domínio próprio (link fixo tipo `meusite.com.br`)
