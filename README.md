# CRM RSPNDS

CRM et ERP léger accessible depuis Outlook et le navigateur : clients, missions, collaborateurs, suivi du temps, absences et préparation de paie.

## Architecture

- `apps/web-addin` : React, TypeScript, Vite, Fluent UI, MSAL et intégration Office.js facultative.
- `api` : Azure Functions TypeScript, API REST, PostgreSQL, Azure Blob Storage et génération PDF côté serveur.
- `packages/shared` : types, validation et règles métier partagées.
- `database/migrations` : schéma relationnel et données fictives.
- `manifest` : manifeste XML Outlook et icônes de ruban.
- `docs` : architecture, sécurité, installation, déploiement, API et guide utilisateur.

Voir [l’architecture](docs/architecture.md) et le [schéma des données](docs/database.md).

## Démarrage local en 9 étapes

Prérequis : Node.js 20 ou ultérieur, npm, PostgreSQL, Azure Functions Core Tools v4 et un tenant Microsoft Entra configuré. Le stockage local peut être remplacé par un compte Azure Blob de développement.

1. Installer les dépendances avec `npm install`.
2. Créer une base PostgreSQL locale et copier `.env.example` vers `.env`.
3. Renseigner l’URL de base locale, les valeurs Entra de votre propre application et l’URL de stockage. Utiliser `DATABASE_SSL=false` uniquement pour PostgreSQL local.
4. Appliquer les migrations versionnées et rejouables avec `npm run migrate --workspace @crm-rspnds/api`. Le fichier `002_demo_data.sql` est une fixture fictive à appliquer explicitement uniquement en développement avec `psql "$DATABASE_URL" -f database/migrations/002_demo_data.sql`.
5. Générer les icônes PNG : `npm run manifest:icons`.
6. Dans un terminal, lancer l’API : `npm run dev:api` (Azure Functions Core Tools doit lire les variables de l’environnement local).
7. Dans un autre terminal, lancer l’interface : `npm run dev:web`.
8. Exécuter `npm test` et `npm run build`.
9. Importer `manifest/outlook-manifest.xml` dans Outlook pour les tests locaux, ou suivre le [guide Outlook](docs/deployment.md).

## Utilisation mobile des agents CV

L’application web peut être installée depuis Safari sur iPhone après son déploiement GitHub Pages :

1. Déployer l’application web avec le workflow GitHub Pages.
2. Renseigner les variables `VITE_ENTRA_*` et `VITE_API_BASE_URL` dans les variables du dépôt.
3. Ajouter l’URL GitHub Pages aux URI de redirection autorisés de l’application Microsoft Entra.
4. Ouvrir l’URL dans Safari, puis utiliser « Ajouter à l’écran d’accueil ».

L’écran **Agents CV** analyse les textes localement dans Safari : le CV et l’offre ne sont ni recherchés sur Internet ni conservés par l’application. Il refuse les annonces salariées ou ambiguës, adapte sans inventer les faits démontrables et prépare une lettre ; il ne lance aucune recherche d’offres ni aucun envoi de candidature.

L’application refuse volontairement l’accès si Entra ID n’est pas configuré; aucun mode d’authentification simulé n’est fourni.

## Configuration et données fictives

Les variables sont documentées dans `.env.example`. Ce fichier ne contient ni secret ni identifiant réel. Ne pas committer `.env`, certificats, jetons ou clés. Les données de démonstration utilisent uniquement `example.invalid` et aucun salaire fictif n’est inséré.

## Paie et conformité

Les calculs légaux ne sont pas fournis. Les règles doivent être paramétrées, sourcées, datées et approuvées par une personne autorisée. Un contrôle incomplet bloque l’émission. Le PDF généré par cette version est un document de préparation, pas un bulletin légal. La conformité du bulletin doit être validée par un professionnel de la paie du pays concerné.

## Git

Utiliser une branche par fonctionnalité (`feature/...`), une revue avant fusion vers `main`, et ne jamais versionner les fichiers locaux contenant des secrets. Les migrations sont ajoutées avec un numéro séquentiel et ne sont pas modifiées après déploiement.
