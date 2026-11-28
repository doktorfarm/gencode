# Worker `gencode-omim` — instrukcja wdrożenia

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

## 3. Utworzenie workera w Cloudflare (bez instalowania czegokolwiek)

1. **dash.cloudflare.com → Workers & Pages → Create → Create Worker**.
2. Nazwa: **`gencode-omim`** (dokładnie tak — wtedy adres zgadza się z ustawieniem w aplikacji). Kliknij *Deploy*.
3. *Edit code* → usuń przykładowy kod → wklej całą zawartość pliku
   [`worker/gencode-omim.js`](./gencode-omim.js) → *Deploy*.
4. *Settings → Variables and Secrets → Add*:
   - typ **Secret**, nazwa **`OMIM_API_KEY`**, wartość: klucz z OMIM,
   - (opcjonalnie) typ **Secret**, nazwa **`NCBI_API_KEY`**, wartość: klucz z NCBI.
5. Zapisz (*Deploy*).

## 4. Sprawdzenie

Otwórz w przeglądarce:

```
https://gencode-omim.krzysztofgolacki.workers.dev/health
```

Powinno pokazać `{"omim":true,"ncbi":true}` (albo `"ncbi":false`, jeśli nie dodałeś klucza NCBI).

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
