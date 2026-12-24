# Architecture applicative

## Vue générale

```text
Outlook / navigateur → React, TypeScript et Fluent UI → API Azure Functions
                                                  ├→ PostgreSQL via repositories
                                                  ├→ Azure Blob Storage privé
                                                  └→ Microsoft Graph (profil, notifications)
```

Le monolithe modulaire sépare les domaines sans introduire de déploiements distribués prématurés. Le client et le volet Outlook utilisent exactement la même application. Office.js est détecté à l’exécution et n’est pas requis dans le navigateur.

## Frontend

MSAL acquiert un jeton Entra pour l’API. Les rôles servent à présenter la navigation et à améliorer l’expérience; l’API reste la source d’autorisation. Fluent UI assure les composants accessibles. Aucun secret serveur n’est embarqué dans Vite.

## API et persistance

Les Functions valident toute entrée avec Zod, authentifient les jetons via les clés publiques Entra et appliquent les permissions sur chaque requête. Les requêtes SQL utilisent des paramètres. Les repositories isolent PostgreSQL du domaine.

Les journaux d’audit sont distincts des données modifiables. Les documents sont privés dans Blob Storage. Les liens de lecture sont temporaires et ne sont émis qu’après contrôle d’accès.

## Domaines

- CRM : clients, adresses, contacts, contrats, interactions et documents.
- RH : collaborateurs, contrat, manager, rémunération restreinte et documents.
- Temps : événements de pointage, corrections motivées, feuilles validées et paramètres d’heures supplémentaires.
- Absences : types configurables, demandes et décisions.
- Préparation de paie : éléments variables, règles versionnées, anomalies, émission et archive.

## Paie

Aucun taux de cotisation ou montant légal n’est codé en dur. Une règle de paie requiert source, date d’effet et approbation humaine. Les données manquantes, les règles non approuvées et les éléments variables non validés bloquent la création du document. La version présente n’est pas un moteur de calcul légal.

**Avertissement :** ce logiciel prépare les éléments de paie. La conformité légale du bulletin doit être validée par un professionnel de la paie du pays concerné.

## Migrations

Les migrations SQL sont séquentielles, relues et appliquées dans l’ordre. Toute évolution publiée ajoute un nouveau fichier; une migration appliquée n’est pas réécrite. Les exports/suppressions de données doivent respecter la politique de conservation et une validation humaine.
