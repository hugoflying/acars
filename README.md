# ACARS

PWA : messages ACARS d'un avion, par immatriculation ou callsign, filtrables par type. Données : airframes.io.

## Mise en ligne (Cloudflare Pages)

1. Envoyer tous ces fichiers à la racine d'un dépôt GitHub.
2. Cloudflare > Workers & Pages > créer un projet **Pages** relié au dépôt. Aucune commande de build, dossier de sortie : `/`.

## Clé API, plus tard

Projet Pages > Settings > Variables and Secrets > ajouter le secret `AIRFRAMES_KEY`, puis relancer un déploiement. Aucun code à modifier.

## Réglages

- Types de message : liste `TYPES` dans `app.js`.
- Tri entre messages lisibles et codés : fonction `readable` dans `app.js`, labels ignorés dans `SKIP` de `_worker.js`.
- Compagnies (équivalence IATA / OACI) : `AIRLINES` dans `_worker.js`.
- Périodes de recherche : `STEPS` dans `_worker.js`.

Polices : Manrope et JetBrains Mono (licence SIL OFL 1.1).
