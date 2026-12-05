# Värkklocka

En värkklocka för förlossningen som också säger till när det är dags att ta
lustgasmasken. Den klockar värkarna och räknar ut när nästa värk väntas. När
värkarna är jämna räknar den ner och visar ”Ta masken nu” en stund innan.

Det är en webbapp (PWA) utan ramverk och utan byggsteg. Den fungerar helt offline,
går att lägga på hemskärmen och sparar allt lokalt i telefonen. Ingen server,
ingen inloggning, ingenting skickas någonstans.

> **Viktigt:** varningen fungerar bara när appen är öppen och skärmen är tänd.
> En webbapp kan inte larma pålitligt i bakgrunden eller när telefonen är låst.
>
> Ett hjälpmedel, inte medicinsk rådgivning. Följ barnmorskans råd.

## Köra lokalt

Kräver [Node.js](https://nodejs.org/) 18 eller senare. Inga paket behöver installeras.

```bash
npm start
```

Öppna http://localhost:8765 i webbläsaren.

Kör testerna:

```bash
npm test
```

### Prova på telefonen innan du publicerar

Starta servern så att den syns på det lokala nätverket:

```bash
HOST=0.0.0.0 npm start
```

Öppna sedan `http://<datorns-ip>:8765` på telefonen (samma wifi). Över vanlig http
fungerar inte offline, kopiering eller wake lock. Det kräver https och fungerar när
appen är publicerad.

## Publicera på GitHub Pages

1. Skapa ett nytt repo på GitHub, till exempel `varkklocka`.
2. Pusha filerna:

   ```bash
   git init
   git add .
   git commit -m "Värkklocka"
   git branch -M main
   git remote add origin https://github.com/<ditt-namn>/varkklocka.git
   git push -u origin main
   ```

3. Gå till repot på GitHub → **Settings** → **Pages**. Under **Build and deployment**
   väljer du **Deploy from a branch**, grenen `main` och mappen `/ (root)`. Spara.
4. Efter någon minut ligger appen på `https://<ditt-namn>.github.io/varkklocka/`.

Alla sökvägar är relativa, så appen fungerar i en undermapp. Den fungerar också på
andra statiska värdar som Netlify eller Cloudflare Pages.

### Publicera en ny version

Service workern cachar allt, så telefonerna behöver få veta att något har ändrats:

```bash
npm run stamp   # uppdaterar VERSION i sw.js efter filernas innehåll
npm test        # fallerar om du glömt stamp eller missat en fil i cachen
git commit -am "Ny version" && git push
```

Nästa gång appen öppnas laddar telefonen ner den nya versionen i bakgrunden och
visar ”En ny version är installerad – Ladda om”. Appen laddar aldrig om av sig själv,
så en pågående värk avbryts inte.

Om du lägger till en ny fil måste den också läggas in i `ASSETS` i `sw.js`.
Testerna säger till om du glömmer det.

## Installera på telefonen

Gör det i god tid och prova testläget hemma.

- **iPhone:** öppna adressen i **Safari**, tryck på Dela-knappen och välj
  **Lägg till på hemskärmen**. På iPhone har hemskärmsappen en egen logg, skild
  från Safari, så använd samma ställe hela tiden.
- **Android:** öppna adressen i **Chrome** och välj **Installera app** i menyn ⋮,
  eller tryck på **Installera appen** under Inställningar i appen.

Öppna appen en gång med nät efter installationen. Under Inställningar står det
sedan ”Klar för offline”.

## Ljud, vibration och skärm

När det är dags spelar appen ett kort ljud och vibrerar, en gång per värk.
Skärmen hålls tänd medan appen är öppen (Screen Wake Lock) och låset tas tillbaka
när appen får fokus igen. Under **Inställningar → Ljud, vibration och skärm**
ser du vad som fungerar på telefonen, och där kan du trycka **Testa varningen**.

- **Ljudet slås på vid första trycket.** Webbläsare spelar inget ljud innan man
  har tryckt någonstans (krav på iPhone). Har appen laddats om och det redan finns
  värkar i loggen visas ”Ljudet är av – tryck för att slå på”.
- **iPhone:** ljudet hörs bara när ljudlöst läge är avstängt och volymen är uppe.
  iPhone kan inte vibrera från en webbapp.
- **Android:** ljud och vibration fungerar i Chrome.
- **Skärmen:** om telefonen inte stöder wake lock visas en varning längst ner.
  Stäng då av automatisk skärmlåsning under förlossningen och ha laddaren i.

Saknas något av detta fungerar appen ändå – skärmen blir gul och visar
”Ta masken nu” oavsett.

## Filer

| Fil | Innehåll |
| --- | --- |
| `calc.js` | All logik som rena funktioner utan DOM: intervall, jämnhet, förutsägelse, förvarning, sammanfattning. |
| `app.js` | Gränssnittet: skärmlägen, logg, redigering, inställningar, testläge. |
| `storage.js` | Sparar i `localStorage` (allt inom try/catch). Testläget sparas aldrig. |
| `pwa.js` | Registrerar service workern, visar uppdateringar och hjälper till med installationen. |
| `alerts.js` | Ljud (Web Audio), vibration och wake lock, med feature detection. |
| `sw.js` | Service worker som cachar alla filer för offline. |
| `manifest.json`, `icons/` | Det som behövs för att installera appen på hemskärmen. |
| `test/` | Enhetstester med `node:test`, utan beroenden. |
| `tools/serve.mjs` | Liten lokal server (`npm start`). |
| `tools/make-icons.mjs` | Ritar ikonerna som PNG (`npm run icons`). |
| `tools/stamp-sw.mjs` | Sätter VERSION i `sw.js` (`npm run stamp`). |

## Så räknar appen

- Intervall räknas alltid från start till start.
- Ett intervall över 20 minuter är en paus. Då börjar förutsägelsen om från noll.
- Typiskt intervall är medianen av de senaste (upp till) 4 intervallen.
- Förutsägelsen visas när det finns minst 3 värkar i följd.
- Värkarna är jämna om alla intervall i fönstret ligger inom ±20 % av medianen.
  Annars visas ingen nedräkning, bara ”Ta masken vid första känningen”.
- Nästa värk väntas vid senaste start + typiskt intervall. ”Ta masken nu” visas
  så långt innan som förvarningen är inställd på (0–60 s, standard 30 s).
- Har väntad start passerats med mer än 30 % av intervallet visas ”Värken dröjer”.
