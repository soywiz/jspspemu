# Keep small remote disc images seekable

## Problem and change

A small ISO went through the full-file executable download path. Short responses at the end of a buffered stream could cause a recursive retry. Send range requests for ISO, CSO and CHD links regardless of size, trim the last read at EOF and retain the body once if a server answers a range with HTTP 200.

## Checks and limits

The new cube.iso test failed because the old URL stream was already fully materialized. It passes with 519 unit tests and three server tests. In an isolated Chrome session, opening a URL for the 468,992-byte sample sent HEAD and one GET for bytes 0–131071. It reached the Cube sample at 60 FPS. Reloading its hash link against a mock that ignored the range also worked with one GET. A server without byte ranges may still send the entire image.

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

> quiero que rediseñes la página del emulador completamente. El display del juego debe cobrar 100% protagonismo, ocupando todo el ancho y la mayoría del alto, en landscape con pantalla táctil debemos tener los botones de psp translúcidos encima solapándose, en vertical debajo. Deben funcionar como se espere; ahora mism oestá roto. Full screen debe estar disponible fácil. Elegir CPU backend lo mueves a developer tools.
> Debe haber un mini sistema operativo con estilo similar a la psp y bonito para cargar las demos. Si nos pasan iso por url hacemos streaming, debemos tener un botón/opción para instalar juego y otro botón para cargar juego. El mini sistema operativo de carga de juegos debe ser accesible con botones y por pantalla tácil. La primera opción debe ser cargar juego y la segunda instalar juego y la tercera cargar juego de url. Debemos poder hacer login en dropbox para guardar ahí la memory stick, los savestates más sutiles

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
