# Worker `gencode-omim` — instrukcja wdrożenia

Jeden worker obsługuje trzy rzeczy (każda włącza się po dodaniu swojego klucza):

| Funkcja | Sekret | Bez klucza |
|---|---|---|
| Opis kliniczny OMIM | `OMIM_API_KEY` | choroby i dziedziczenie z Ensembl/Monarch, bez opisu klinicznego |
| Szybsze zapytania NCBI (ClinVar) | `NCBI_API_KEY` | NCBI pytane bezpośrednio, limit 3/s |
| **Recenzja raportu: Claude Opus 5.5** | `ANTHROPIC_API_KEY` | brak recenzji |

Worker trzyma klucze API OMIM i NCBI na serwerze Cloudflare. Strona GenCode nigdy ich nie widzi.
Aplikacja jest już przygotowana: gdy worker zacznie działać pod adresem
`https://gencode-omim.krzysztofgolacki.workers.dev`, GenCode sam zacznie z niego korzystać
(ustawienie `OMIM_PROXY_URL` w `js/ai-config.js`). Do tego czasu działa tak jak dotąd.

## 1. Klucz OMIM (raz)

1. Wejdź na **https://omim.org/api** i wypełnij wniosek o klucz API.
2. Dla zastosowań akademickich i niekomercyjnych klucz jest bezpłatny; OMIM zatwierdza wniosek ręcznie (zwykle kilka dni).
3. Przeczytaj warunki użycia: wyświetlanie danych OMIM w Twojej aplikacji musi być z nimi zgodne
   (podanie źródła „© OMIM®, Johns Hopkins University” jest dodawane automatycznie, bez pobierania bazy hurtem).

## 2. Klucz NCBI (opcjonalnie, 2 minuty)

1. Zaloguj się na **https://www.ncbi.nlm.nih.gov/account/**.
2. *Account settings → API Key Management → Create an API Key*.
3. Podnosi limit zapytań do ClinVar/OMIM w NCBI z 3 do 10 na sekundę.

## 2b. Klucz Anthropic — recenzent Claude Opus 5.5 (opcjonalnie)

1. **https://console.anthropic.com** → zaloguj się → *Settings → API Keys → Create Key* (nazwa np. `gencode-review`).
2. *Settings → Billing*: doładuj konto. Koszt (Claude Opus 5.5: $4 / $20 za milion tokenów; tokeny „myślenia” liczą się
   jak wyjście): panel trzech recenzentów to ok. **0,10–0,30 USD za przypadek** przy domyślnym `REVIEW_EFFORT=medium`
   (przy `high` ok. 2–3× więcej). Koszt każdej recenzji jest pokazany w raporcie. Ponowna recenzja identycznego
   raportu jest brana z pamięci (30 dni), bez opłaty.
3. W *Settings → Limits* ustaw miesięczny limit wydatków (np. $10), żeby nic Cię nie zaskoczyło.
4. **Nie wklejaj klucza nigdzie poza Cloudflare** (ani do czatu, ani do kodu).

Co trafia do Anthropic: wyłącznie dane z baz (ClinVar, gnomAD, OMIM, predyktory) i teksty raportu napisane przez AI
lub aplikację. Surowy tekst wyniku, plik i zdjęcie **nie** są wysyłane.

## 3. Utworzenie workera w Cloudflare (bez instalowania czegokolwiek)

1. **dash.cloudflare.com → Workers & Pages → Create → Create Worker**.
2. Nazwa: **`gencode-omim`** (dokładnie tak — wtedy adres zgadza się z ustawieniem w aplikacji). Kliknij *Deploy*.
3. *Edit code* → usuń przykładowy kod → wklej całą zawartość pliku
   [`worker/gencode-omim.js`](./gencode-omim.js) → *Deploy*.
4. *Settings → Variables and Secrets → Add*:
   - typ **Secret**, nazwa **`OMIM_API_KEY`**, wartość: klucz z OMIM,
   - (opcjonalnie) typ **Secret**, nazwa **`NCBI_API_KEY`**, wartość: klucz z NCBI,
   - (opcjonalnie) typ **Secret**, nazwa **`ANTHROPIC_API_KEY`**, wartość: klucz z Anthropic.
5. Zapisz (*Deploy*).

## 4. Sprawdzenie

Otwórz w przeglądarce:

```
https://gencode-omim.krzysztofgolacki.workers.dev/health
```

Powinno pokazać np. `{"omim":true,"ncbi":true,"review":true,"allowed":false}` — `true` przy każdym dodanym kluczu
(`allowed` dotyczy strony, z której pytasz; otwarte bezpośrednio w przeglądarce będzie `false`, to normalne).

**Recenzja wymaga kodu dostępu** (tego samego, co analiza AI; aplikacja wysyła kod zapisany po udanej analizie AI).
Worker sprawdza kod na jeden z dwóch sposobów — wybierz jeden:
- **(polecane) Service binding**: *gencode-omim → Settings → Bindings → Add → Service binding*, nazwa **`GENCODE_AI`**,
  usługa **`gencode-ai`**. Kody nie są kopiowane — sprawdza je worker `gencode-ai`.
- albo sekret **`ACCESS_CODES`** z tymi samymi kodami co w `gencode-ai` (po przecinku).

Bez żadnego z nich recenzja zwraca błąd „sprawdzanie kodu nieskonfigurowane” (celowo: płatna funkcja nie działa bez kodu).
Opcjonalny **dzienny limit recenzji**: *Bindings → KV namespace* o nazwie **`USAGE`** (może być ten sam co w `gencode-ai`)
i zmienna `REVIEW_DAILY_LIMIT` (domyślnie 20). Recenzje z pamięci (bez opłaty) się nie liczą.

Recenzja uruchamia się **tylko przyciskiem** **„🔍 Panel recenzentów: Claude Opus 5.5”** w karcie „Podsumowanie dowodów”
(trzy role: genetyk kliniczny, diagnosta laboratoryjny, komunikacja z pacjentem). Poziom myślenia można zmienić zmienną
`REVIEW_EFFORT` (zwykła zmienna, nie sekret): `low` | `medium` | `high`.

Potem w GenCode dodaj przypadek — w raporcie (Widok Badawczy, Poziom 3) przy chorobach z OMIM pojawi się
rozwijane **„Opis kliniczny OMIM”**, a dziedziczenie będzie oznaczone „(OMIM)”.

## Bezpieczeństwo

- Klucze są sekretami Cloudflare — nie ma ich w kodzie ani w repozytorium.
- Worker odpowiada danymi tylko stronom `https://doktorfarm.github.io` i `https://gencode.pages.dev`
  (oraz `localhost` do testów); inne strony dostają błąd 403. Dodatkowe adresy (np. nowe konto GitHub,
  własna domena): zmienna `ALLOWED_ORIGINS` (lista po przecinku, np. `https://nowekonto.github.io`).
- Jeśli strona działa pod adresem, którego worker nie zna, GenCode sam to wykryje (`/health` → `"allowed": false`)
  i będzie pytał NCBI bezpośrednio — ClinVar dalej działa, brakuje tylko opisu klinicznego OMIM.
- Do OMIM trafiają wyłącznie numery MIM chorób, do NCBI — nazwy genów i zapisy wariantów. Żadnych danych pacjenta.
- Odpowiedzi są zapamiętywane na 7 dni (OMIM) i 1 dzień (NCBI), żeby nie przekraczać limitów.

---

# Worker `gencode-ai` — analiza AI (Gemini)

Kod: [`worker/gencode-ai.js`](./gencode-ai.js) — kopia tego, co działa w Cloudflare (pod adresem
`https://gencode-ai.krzysztofgolacki.workers.dev`). Po każdej zmianie w Cloudflare zaktualizuj ten plik
(albo odwrotnie: zmieniaj tutaj i wklejaj do Cloudflare).

| Ustawienie | Typ | Opis |
|---|---|---|
| `GEMINI_API_KEY` | Secret | klucz z Google AI Studio |
| `ACCESS_CODES` | Secret | kody dostępu, po przecinku — **tylko tutaj**, nigdy w kodzie ani w repozytorium |
| `USAGE` | KV | liczniki dziennych analiz |
| `DAILY_LIMIT` / `GLOBAL_DAILY_LIMIT` | zmienna | limit na kod / na wszystkich (domyślnie 10 / 30) |
| `MODEL` / `FALLBACK_MODEL` | zmienna | model Gemini i zapasowy przy przeciążeniu |
| `MAX_OUTPUT_TOKENS` | zmienna | limit długości odpowiedzi łącznie z „myśleniem” (domyślnie 32768) |
| `THINKING_LEVEL` | zmienna | Gemini 3.x: `low` (domyślnie) / `medium` / `high` |

Od 2026-12-02 `/analyze` prosi AI wyłącznie o **tekst raportu** (tytuł, wniosek, uzasadnienie, tekst i karta dla pacjenta)
i wymusza kompletną odpowiedź schematem (`responseSchema`). Rodowód, plan badań rodziny, ryzyka i kafelki tworzy aplikacja
z własnych reguł i danych z baz. Jeśli model nie przyjmie schematu, worker sam ponawia zapytanie bez niego.

Aktualizacja: *Workers & Pages → gencode-ai → Edit code* → zastąp cały kod zawartością pliku → *Deploy*.
Sekrety i zmienne zostają bez zmian.
