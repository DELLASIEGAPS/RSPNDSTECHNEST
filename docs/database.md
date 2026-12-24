# Schéma de données

PostgreSQL constitue le stockage transactionnel. Les clés sont des UUID, les temps UTC (`timestamptz`), les périodes métier des dates explicites. Les binaires ne sont jamais stockés en base.

## Relations principales

```text
client ─┬─ client_contact
        ├─ client_address
        ├─ client_contract
        └─ mission ─ mission_assignment ─ employee

user_account ─ role_assignment ─ employee
employee ─┬─ employee_compensation (accès Paie / Administrateur)
          ├─ time_event ─ timesheet_period
          ├─ absence_request ─ absence_type
          ├─ leave_balance_ledger
          └─ payroll_employee_item ─ payroll_variable

payroll_period ─ payroll_run ─ payslip ─ document_metadata / Blob Storage
payroll_rule_set ─ payroll_rule ─ payroll_rule_approval
Toutes les modifications sensibles ─ audit_log
```

## Tables

| Tables                                                                        | Contenu et contraintes                                                                          |
| ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `user_account`, `role_assignment`                                             | Identité Entra `oid`, rôle attribué, périmètre et auteur.                                       |
| `client`, `client_contact`, `client_address`, `client_contract`               | Comptes clients, contacts, adresses et périodes contractuelles.                                 |
| `employee`, `employee_compensation`                                           | Données RH séparées du salaire de référence sensible; aucune valeur salariale de démonstration. |
| `mission`, `mission_assignment`, `mission_rate`                               | Mission client, affectations et tarifs à validité datée. Les rapports restent préparatoires.    |
| `time_event`, `timesheet_period`                                              | Pointage individuel, motif des corrections et état d’approbation.                               |
| `absence_type`, `absence_request`, `leave_balance_ledger`                     | Types paramétrables, demandes et registre de mouvements justifiant le solde.                    |
| `payroll_period`, `payroll_rule_set`, `payroll_rule`, `payroll_rule_approval` | Périodes, versions, sources, dates d’effet et approbations humaines obligatoires.               |
| `payroll_employee_item`, `payroll_variable`, `payroll_run`, `payslip`         | Temps/absences et éléments validés; identifiant de bulletin unique et référence Blob.           |
| `document_metadata`, `client_interaction`                                     | Métadonnées de documents privés et historiques d’interaction sans corps de courriel.            |
| `audit_log`, `privacy_request`                                                | Historique append-only côté application et demandes d’export/suppression à approuver.           |

Migration initiale : `database/migrations/001_initial_schema.sql`. Données fictives : `database/migrations/002_demo_data.sql`; le courriel de test éventuel utilise le domaine non routable `example.invalid`.

Les rôles de base de données du déploiement doivent empêcher les modifications directes de l’audit par les comptes applicatifs. Les accès compensations et bulletins doivent être restreints en SQL et au niveau de l’API.
