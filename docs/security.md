# Sécurité et données personnelles

## Contrôles implémentés

- Authentification par jeton Microsoft Entra ID vérifié avec les clés publiques du tenant, l’émetteur et l’audience attendus.
- Permissions vérifiées dans l’API, paramètres d’entrée validés avec Zod et requêtes SQL paramétrées.
- Données de rémunération séparées. La liste publique de collaborateurs ne renvoie pas les salaires.
- Stockage Blob privé; génération des liens temporaires après vérification de propriété/permission.
- Aucun corps de courriel n’est copié par défaut.
- Politique CORS par liste d’origines autorisées; réponses sans cache.

## À configurer avant déploiement

- Attribuer uniquement les rôles Entra nécessaires et protéger les actions de paie par une approbation humaine hors de l’application.
- Activer TLS partout, identité managée, chiffrement et sauvegardes chiffrées pour PostgreSQL et Blob Storage.
- Configurer le moindre privilège PostgreSQL, l’accès privé réseau, les secrets dans Azure Key Vault, la journalisation et les alertes.
- Définir les durées de conservation par catégorie et contrôler toute demande d’export/suppression avant exécution.
- Réviser les règles d’accès, journaux d’audit et dépendances avant chaque version.
- Ne jamais téléverser de .env, jeton, mot de passe, certificat ni donnée réelle dans les fixtures.

Le journal d’audit doit être protégé en écriture dans PostgreSQL en production (compte applicatif dédié et privilèges minimaux). Les demandes de suppression sont tracées et approuvées; elles ne suppriment pas les obligations légales de conservation.
