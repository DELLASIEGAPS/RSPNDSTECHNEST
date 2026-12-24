# Déploiement Azure et Microsoft 365

## Azure

1. Créer des ressources dédiées : Azure Functions (Node.js), Azure Database for PostgreSQL, compte Blob privé, Application Insights et Key Vault.
2. Enregistrer une application Microsoft Entra pour le frontend et une audience distincte pour l’API. Configurer les URI de redirection Web et les rôles d’application.
3. Déployer l’API et le frontend sur des hôtes HTTPS distincts. Restreindre CORS aux origines exactes du frontend et de l’add-in.
4. Activer l’identité managée des Functions; lui accorder uniquement les rôles Blob nécessaires (lecture, écriture et user delegation SAS) et l’accès Key Vault.
5. Configurer `DATABASE_URL`, les variables `ENTRA_*`, `AZURE_STORAGE_ACCOUNT_URL`, `AZURE_STORAGE_CONTAINER` et `CORS_ALLOWED_ORIGINS` dans la configuration sécurisée de l’application.
6. Appliquer chaque migration versionnée avec un compte de déploiement temporaire, puis tester les autorisations avec des comptes de test par rôle.
7. Construire via `npm ci`, `npm test`, `npm run lint`, `npm run typecheck` et `npm run build`; déployer les artefacts compilés.
8. Configurer sauvegardes, rétention, supervision et alertes. Valider le plan de restauration et les procédures de suppression/export.

Ne pas activer d’accès anonyme Blob ni publier de chaîne SAS permanente. Le lien de téléchargement de l’API expire après cinq minutes.

## Outlook — test individuel

1. Servir le frontend en HTTPS sur l’URL inscrite dans le manifeste; pour le développement local utiliser un certificat approuvé par le système.
2. Regénérer les icônes avec `npm run manifest:icons`.
3. Dans Outlook sur le Web, ouvrir **Gérer les compléments** puis **Mes compléments** et utiliser l’import du manifeste personnalisé (le libellé varie selon la version).
4. Ouvrir un courriel en lecture et utiliser le bouton **Ouvrir le CRM** du ruban.
5. Vérifier également l’accès direct à l’URL du frontend dans un navigateur. Les deux modes utilisent le même code.

## Centre d’administration Microsoft 365

1. Depuis le Centre d’administration Microsoft 365, ouvrir **Paramètres > Applications intégrées**.
2. Choisir le déploiement d’une application personnalisée, charger `manifest/outlook-manifest.xml` et attribuer les utilisateurs/groupes pilotes.
3. Vérifier domaines, URLs HTTPS, icônes et consentement Entra dans le tenant cible avant publication générale.
4. Déployer d’abord à un groupe pilote; étendre l’affectation après validation Outlook sur le Web et Outlook de bureau.

Le manifeste est configuré pour GitHub Pages à l’adresse `https://dellasiegaps.github.io/RSPNDSTECHNEST/`. Utiliser le même nom d’hôte HTTPS pour toute destination de production centralisée.

## Limites fonctionnelles à traiter

Les notifications Graph, la rotation d’audit, les exports CSV/PDF de relevés et récapitulatifs, et les contacts/contrats doivent être terminés avant la mise en production. La génération PDF présente crée un document de préparation et ne calcule aucun barème légal.
