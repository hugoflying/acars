# ACARS

PWA : messages ACARS d'un avion, par immatriculation ou callsign, filtrables par type. Données : airframes.io.

## Mise en ligne (Cloudflare Pages)

1. Envoyer tous ces fichiers à la racine d'un dépôt GitHub.
2. Cloudflare > Workers & Pages > créer un projet **Pages** relié au dépôt. Aucune commande de build, dossier de sortie : `/`.

## Clé API, plus tard

Projet Pages > Settings > Variables and Secrets > ajouter le secret `AIRFRAMES_KEY`, puis relancer un déploiement. Aucun code à modifier.

L'accès sans clé (60 requêtes par minute) sert en premier ; la clé (10 par minute, 500 par jour en gratuit) prend le relais s'il est refusé, et inversement. La clé doit être de type « Full access » : Airframes refuse la recherche aux clés « Read-only ». Pour mettre la clé en premier avec une offre payante, changer l'ordre dans `ask` (`_worker.js`).

## Notifications des avions suivis

- `wrangler.jsonc` relie le site à la base D1 `acars-push` (tables : `schema.sql`). Ce fichier remplace les liaisons du tableau de bord ; les secrets, eux, restent dans le tableau de bord.
- `push.js` : abonnements, surveillance, envoi. `lib.js` : lecture des messages, commune à l'app et au serveur.
- `cron/` : petit Worker séparé qui appelle `/api/tick` chaque minute. Installation :

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/hugoflying/acars/tree/main/cron)

## Réglages

- Types de message : liste `TYPES` dans `lib.js`.
- Tri entre messages lisibles et codés : fonction `readable` dans `lib.js`, labels ignorés dans `SKIP` de `_worker.js`.
- Compagnies (équivalence IATA / OACI) : `AIRLINES` dans `_worker.js`.
- Actualisation : 60 s par recherche et 2 min pour les avions suivis (10 au maximum), fonctions `tick` et `poll` dans `app.js`.
- Barre du bas d'Android : `theme_color` de `manifest.webmanifest` (une seule couleur possible, pas de version claire / sombre).
- Périodes de recherche : `WINDOWS` et `PLAN` dans `_worker.js` (3 jours, par tranches de 6 h pour un callsign).

Polices : Manrope et JetBrains Mono (licence SIL OFL 1.1).
