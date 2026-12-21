# Limit Dropbox transfers to game saves and emulator states

## Problem and change

The installed game library already lived in a separate database. A file in the emulated Memory Stick's GAME or ISO directories could still enter a manual backup. Filter keys before opening files and check both the key and record name during backup and restore. Only descendants of PSP/SAVEDATA and PSP/SAVESTATES qualify. No requests are issued for an empty selection.

## Verification

A disposable browser profile with mocked Dropbox endpoints initially sent five files, including a test executable, an ISO and a path containing a parent segment. Repeating the test with the filter sent exactly the two expected save files and the index. Restoring reproduced the original bytes. Corrupting a block failed before local writes. The build, 522 unit tests and three server tests passed.

## Limits

The action remains an explicit backup. A homebrew program that stores data outside the PSP save directories must manage those files separately. No live Dropbox account was accessed.

## Prompts

> pues sigue arreglando los que quedan uno a uno y luego revisa los de ingame hasta que estén todos en perfect. haz commit y push de cada arreglo

> haz que los juegos instalados no se suban a dropbox, pero los saves sí

## Execution metadata

- Date — 2026-12-21
- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
