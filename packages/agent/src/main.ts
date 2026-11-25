#!/usr/bin/env node
/**
 * Point d'entrée depuis le dépôt : `npm --prefix packages run --silent terraloom -- <commande>`
 * (les chemins sont alors relatifs au dossier d'où npm a été lancé).
 */
import { runProcess } from "./process";

await runProcess();
