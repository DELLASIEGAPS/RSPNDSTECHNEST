import { useEffect, useState } from "react";
import {
  Badge,
  Button,
  Card,
  CardHeader,
  Field,
  Input,
  MessageBar,
  MessageBarBody,
  Option,
  Select,
  Spinner,
  Tab,
  TabList,
  Text,
  Textarea,
  Title1,
  Title2,
} from "@fluentui/react-components";
import { hasPermission } from "@crm-rspnds/shared";
import { useAuth } from "../auth";
import { apiRequest } from "../api";
import { getOpenedEmailReference, isOutlookHost } from "../office";
import { analyzeCv, type CvAgentResult } from "../cv-agent";
import type { FormEvent, ReactNode } from "react";

async function downloadFile(path: string, getAccessToken: () => Promise<string>) {
  const token = await getAccessToken();
  const baseUrl = import.meta.env["VITE_API_BASE_URL"] ?? "http://localhost:7071";
  const response = await fetch(new URL(`/api/v1${path}`, baseUrl), {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!response.ok) {
    throw new Error(`Le téléchargement a échoué (${response.status}).`);
  }
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download =
    response.headers.get("content-disposition")?.match(/filename="([^"]+)"/)?.[1] ?? "export";
  anchor.click();
  URL.revokeObjectURL(url);
}

type Screen =
  | "dashboard"
  | "clients"
  | "employees"
  | "missions"
  | "cv"
  | "time"
  | "absences"
  | "payroll"
  | "payslips"
  | "admin";

const navigation: readonly {
  key: Screen;
  label: string;
  permission?: Parameters<typeof hasPermission>[1];
}[] = [
  { key: "dashboard", label: "Accueil", permission: "dashboard:read" },
  { key: "clients", label: "Clients", permission: "clients:read" },
  { key: "employees", label: "Collaborateurs", permission: "employees:read" },
  { key: "missions", label: "Missions", permission: "clients:read" },
  { key: "cv", label: "Agents CV", permission: "dashboard:read" },
  { key: "time", label: "Pointage", permission: "time:read" },
  { key: "absences", label: "Congés et absences", permission: "absence:read" },
  { key: "payroll", label: "Préparation de paie", permission: "payroll:read" },
  { key: "payslips", label: "Mes documents de paie", permission: "payslips:read" },
  { key: "admin", label: "Administration", permission: "admin:write" },
];

export function App() {
  const auth = useAuth();
  const profile = useResource<{ roles: readonly string[] }>(
    "/me",
    auth.getAccessToken,
    auth.configured && auth.accountName.length > 0,
  );
  const [screen, setScreen] = useState<Screen>("dashboard");
  const [message, setMessage] = useState("");

  if (!auth.configured) {
    return (
      <main className="setup">
        <Title1>Configuration Microsoft Entra ID requise</Title1>
        <Text>
          Copiez le fichier .env.example en .env, renseignez les paramètres de votre application
          Entra ID et définissez VITE_API_BASE_URL. L’authentification de démonstration est
          volontairement désactivée.
        </Text>
      </main>
    );
  }

  if (!auth.accountName) {
    return (
      <main className="setup">
        <Title1>CRM RSPNDS</Title1>
        <Text>Connectez-vous avec votre compte Microsoft professionnel.</Text>
        <Button appearance="primary" onClick={() => void auth.signIn()}>
          Se connecter
        </Button>
      </main>
    );
  }

  const visibleNavigation = navigation.filter(
    (item) => item.permission && hasPermission(profile.data?.roles ?? [], item.permission),
  );

  return (
    <div className="app-shell">
      <header className="topbar">
        <div>
          <Text weight="bold">RSPNDS</Text>
          <Badge appearance="outline">{isOutlookHost() ? "Outlook" : "Navigateur"}</Badge>
        </div>
        <div className="user-area">
          <Text>{auth.accountName}</Text>
          <Button size="small" appearance="subtle" onClick={() => void auth.signOut()}>
            Déconnexion
          </Button>
        </div>
      </header>
      <nav className="navigation" aria-label="Navigation principale">
        <TabList
          selectedValue={screen}
          onTabSelect={(_, data) => setScreen(data.value as Screen)}
          vertical
        >
          {visibleNavigation.map((item) => (
            <Tab key={item.key} value={item.key}>
              {item.label}
            </Tab>
          ))}
        </TabList>
      </nav>
      <main className="content">
        {message && (
          <MessageBar intent="warning">
            <MessageBarBody>{message}</MessageBarBody>
          </MessageBar>
        )}
        <ScreenContent
          key={screen}
          screen={screen}
          setMessage={setMessage}
          getAccessToken={auth.getAccessToken}
          roles={profile.data?.roles ?? []}
        />
      </main>
    </div>
  );
}

interface ScreenContentProps {
  screen: Screen;
  setMessage: (message: string) => void;
  getAccessToken: () => Promise<string>;
  roles: readonly string[];
}

function ScreenContent({ screen, setMessage, getAccessToken, roles }: ScreenContentProps) {
  switch (screen) {
    case "dashboard":
      return <Dashboard getAccessToken={getAccessToken} />;
    case "clients":
      return <Clients getAccessToken={getAccessToken} setMessage={setMessage} />;
    case "employees":
      return <Employees getAccessToken={getAccessToken} roles={roles} setMessage={setMessage} />;
    case "missions":
      return <Missions getAccessToken={getAccessToken} setMessage={setMessage} />;
    case "cv":
      return <CvAgents />;
    case "time":
      return <TimeTracking getAccessToken={getAccessToken} setMessage={setMessage} />;
    case "absences":
      return <Absences getAccessToken={getAccessToken} setMessage={setMessage} />;
    case "payroll":
      return <Payroll getAccessToken={getAccessToken} roles={roles} setMessage={setMessage} />;
    case "payslips":
      return <Payslips getAccessToken={getAccessToken} setMessage={setMessage} />;
    case "admin":
      return <Administration roles={roles} />;
  }
}

function useResource<T>(path: string, getAccessToken: () => Promise<string>, enabled = true) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!enabled) {
      setData(null);
      setError("");
      setLoading(false);
      return;
    }
    let active = true;
    setLoading(true);
    void apiRequest<T>(path, getAccessToken)
      .then((result) => {
        if (active) {
          setData(result);
          setError("");
        }
      })
      .catch((cause: unknown) => {
        if (active) {
          setError(cause instanceof Error ? cause.message : "Impossible de charger les données.");
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [enabled, getAccessToken, path]);

  return { data, error, loading };
}

function ScreenFrame({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="screen">
      <Title1>{title}</Title1>
      {children}
    </section>
  );
}

function ResourceState({ loading, error }: { loading: boolean; error: string }) {
  if (loading) return <Spinner label="Chargement…" />;
  if (error)
    return (
      <MessageBar intent="error">
        <MessageBarBody>{error}</MessageBarBody>
      </MessageBar>
    );
  return null;
}

function CvAgents() {
  const [cvText, setCvText] = useState("");
  const [jobOffer, setJobOffer] = useState("");
  const [availability, setAvailability] = useState("");
  const [candidateName, setCandidateName] = useState("");
  const [result, setResult] = useState<CvAgentResult | null>(null);

  function analyze() {
    setResult(analyzeCv({ cvText, jobOffer, availability, candidateName }));
  }

  function downloadText(filename: string, text: string) {
    const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.click();
    URL.revokeObjectURL(url);
  }

  async function copyText(text: string) {
    await navigator.clipboard.writeText(text);
  }

  return (
    <ScreenFrame title="Agents CV">
      <MessageBar intent="info">
        <MessageBarBody>
          Analyse locale dans le navigateur. Les textes ne sont ni recherchés sur Internet ni
          conservés par l’application.
        </MessageBarBody>
      </MessageBar>
      <div className="cv-grid">
        <Card>
          <CardHeader header={<Title2>Documents</Title2>} />
          <div className="cv-form">
            <Field label="Votre nom">
              <Input
                value={candidateName}
                onChange={(_, data) => setCandidateName(data.value)}
                placeholder="Nom affiché dans la lettre"
              />
            </Field>
            <Field label="Disponibilité">
              <Input
                value={availability}
                onChange={(_, data) => setAvailability(data.value)}
                placeholder="Ex. immédiate, septembre 2027"
              />
            </Field>
            <Field label="CV complet">
              <Textarea
                value={cvText}
                onChange={(_, data) => setCvText(data.value)}
                rows={10}
                placeholder="Collez ici le texte intégral de votre CV"
              />
            </Field>
            <Field label="Offre de mission complète">
              <Textarea
                value={jobOffer}
                onChange={(_, data) => setJobOffer(data.value)}
                rows={8}
                placeholder="Collez l’annonce avec son statut, ses exigences et son TJM"
              />
            </Field>
            <Button appearance="primary" onClick={analyze} disabled={!cvText.trim() || !jobOffer.trim()}>
              Analyser l’adéquation
            </Button>
          </div>
        </Card>

        {result && (
          <Card>
            <CardHeader
              header={<Title2>Résultat</Title2>}
              description={
                <Badge appearance="outline">
                  {result.freelance ? `Adéquation ${result.verdict}` : "Mission refusée"}
                </Badge>
              }
            />
            <div className="cv-result">
              {result.reasons.map((reason) => (
                <Text key={reason}>• {reason}</Text>
              ))}
              {result.freelance && (
                <>
                  <Field label="Mots-clés démontrés">
                    <Text>
                      {result.matchedKeywords.join(", ") || "Aucun mot-clé clairement démontré"}
                    </Text>
                  </Field>
                  <Field label="Points à confirmer">
                    <Text>
                      {result.missingKeywords.join(", ") || "Aucun point majeur détecté"}
                    </Text>
                  </Field>
                  <div className="cv-document">
                    <div className="button-row">
                      <Title2>CV ciblé</Title2>
                      <Button
                        size="small"
                        onClick={() => void copyText(result.targetedCv)}
                      >
                        Copier
                      </Button>
                      <Button
                        size="small"
                        onClick={() => downloadText("CV-cible.txt", result.targetedCv)}
                      >
                        Télécharger
                      </Button>
                    </div>
                    <Textarea
                      value={result.targetedCv}
                      readOnly
                      rows={12}
                      resize="vertical"
                    />
                  </div>
                  <div className="cv-document">
                    <div className="button-row">
                      <Title2>Lettre de motivation</Title2>
                      <Button
                        size="small"
                        onClick={() => void copyText(result.coverLetter)}
                      >
                        Copier
                      </Button>
                      <Button
                        size="small"
                        onClick={() => downloadText("lettre-motivation.txt", result.coverLetter)}
                      >
                        Télécharger
                      </Button>
                    </div>
                    <Textarea
                      value={result.coverLetter}
                      readOnly
                      rows={10}
                      resize="vertical"
                    />
                  </div>
                </>
              )}
              <Text>{result.atsNote}</Text>
            </div>
          </Card>
        )}
      </div>
    </ScreenFrame>
  );
}

function Dashboard({ getAccessToken }: { getAccessToken: () => Promise<string> }) {
  const { data, error, loading } = useResource<Record<string, number>>(
    "/dashboard",
    getAccessToken,
  );
  const cards = [
    ["Clients actifs", data?.activeClients],
    ["Collaborateurs présents", data?.presentEmployees],
    [
      "Heures du mois",
      data?.monthMinutes === undefined ? undefined : Math.round(data.monthMinutes / 60),
    ],
    ["Congés en attente", data?.pendingAbsences],
    ["Bulletins à préparer", data?.pendingPayslips],
  ];
  return (
    <ScreenFrame title="Tableau de bord">
      <ResourceState loading={loading} error={error} />
      <div className="metric-grid">
        {cards.map(([label, value]) => (
          <Card key={String(label)}>
            <CardHeader header={<Text>{String(label)}</Text>} />
            <Text className="metric">{value ?? "—"}</Text>
          </Card>
        ))}
      </div>
    </ScreenFrame>
  );
}

interface Client {
  id: string;
  name: string;
  registrationNumber: string | null;
  status: string;
}

interface ClientDetails extends Client {
  contacts: readonly {
    id: string;
    displayName: string;
    email: string | null;
    phone: string | null;
  }[];
  addresses: readonly {
    id: string;
    label: string;
    street: string;
    city: string;
    postalCode: string;
  }[];
  contracts: readonly {
    id: string;
    reference: string;
    startsOn: string;
    endsOn: string | null;
    status: string;
  }[];
  interactions: readonly { id: string; type: string; subject: string; occurredAt: string }[];
  missions: readonly { id: string; title: string; status: string }[];
}

function Clients({
  getAccessToken,
  setMessage,
}: {
  getAccessToken: () => Promise<string>;
  setMessage: (message: string) => void;
}) {
  const [refresh, setRefresh] = useState(0);
  const { data, error, loading } = useResource<readonly Client[]>(
    `/clients?refresh=${refresh}`,
    getAccessToken,
  );
  const [name, setName] = useState("");
  const [registrationNumber, setRegistrationNumber] = useState("");
  const [selectedClientId, setSelectedClientId] = useState("");
  const details = useResource<ClientDetails>(
    `/clients/${selectedClientId}`,
    getAccessToken,
    selectedClientId.length > 0,
  );

  async function linkOpenedEmail() {
    try {
      const itemId = getOpenedEmailReference();
      if (!itemId) {
        throw new Error("Aucun courriel Outlook ouvert n’est disponible.");
      }
      if (!selectedClientId) {
        throw new Error("Sélectionnez ou saisissez l’identifiant du client.");
      }
      await apiRequest("/interactions", getAccessToken, {
        method: "POST",
        body: JSON.stringify({
          clientId: selectedClientId,
          subject: "Courriel Outlook lié",
          externalReference: itemId,
        }),
      });
      setMessage("Référence du courriel liée au client; son contenu n’a pas été copié.");
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : "Association du courriel impossible.");
    }
  }

  async function createFollowUp() {
    try {
      if (!selectedClientId) throw new Error("Saisissez l’identifiant du client.");
      await apiRequest("/follow-up-tasks", getAccessToken, {
        method: "POST",
        body: JSON.stringify({ clientId: selectedClientId, title: "Suivi client depuis Outlook" }),
      });
      setMessage("Tâche de suivi créée.");
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : "Création de la tâche impossible.");
    }
  }

  async function createClient(event: FormEvent) {
    event.preventDefault();
    try {
      await apiRequest<Client>("/clients", getAccessToken, {
        method: "POST",
        body: JSON.stringify({
          name,
          registrationNumber: registrationNumber || undefined,
          status: "ACTIVE",
        }),
      });
      setName("");
      setRegistrationNumber("");
      setRefresh((value) => value + 1);
      setMessage("Client créé. Actualisez la page pour afficher les données mises à jour.");
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : "Création impossible.");
    }
  }

  return (
    <ScreenFrame title="Clients">
      <ResourceState loading={loading} error={error} />
      <form className="inline-form" onSubmit={(event) => void createClient(event)}>
        <Field label="Nom du client">
          <Input
            value={name}
            onChange={(_, data) => setName(data.value)}
            required
            maxLength={200}
          />
        </Field>
        <Field label="SIRET ou identifiant (facultatif)">
          <Input
            value={registrationNumber}
            onChange={(_, data) => setRegistrationNumber(data.value)}
            maxLength={32}
          />
        </Field>
        <Button appearance="primary" type="submit">
          Créer
        </Button>
      </form>
      <div className="inline-form">
        <Field label="Client pour le suivi Outlook">
          <Select value={selectedClientId} onChange={(_, data) => setSelectedClientId(data.value)}>
            <Option value="">Sélectionnez un client</Option>
            {data?.map((client) => (
              <Option key={client.id} value={client.id} text={client.name}>
                {client.name}
              </Option>
            ))}
          </Select>
        </Field>
        {isOutlookHost() && (
          <Button onClick={() => void linkOpenedEmail()}>Lier le courriel ouvert</Button>
        )}
        <Button onClick={() => void createFollowUp()}>Créer une tâche de suivi</Button>
      </div>
      <DataTable headers={["Client", "SIRET / identifiant", "Statut"]}>
        {data?.map((client) => (
          <tr
            key={client.id}
            onClick={() => setSelectedClientId(client.id)}
            aria-selected={selectedClientId === client.id}
            className="selectable-row"
          >
            <td>{client.name}</td>
            <td>{client.registrationNumber ?? "—"}</td>
            <td>{client.status}</td>
          </tr>
        ))}
      </DataTable>
      {selectedClientId && (
        <section className="details-panel">
          <Title2>{details.data?.name ?? "Fiche client"}</Title2>
          <ResourceState loading={details.loading} error={details.error} />
          {details.data && (
            <>
              <Text>
                Contacts :{" "}
                {details.data.contacts.map((contact) => contact.displayName).join(", ") || "Aucun"}
              </Text>
              <Text>
                Adresses :{" "}
                {details.data.addresses
                  .map(
                    (address) =>
                      `${address.label} — ${address.street}, ${address.postalCode} ${address.city}`,
                  )
                  .join("; ") || "Aucune"}
              </Text>
              <Text>
                Contrats :{" "}
                {details.data.contracts
                  .map((contract) => `${contract.reference} (${contract.status})`)
                  .join(", ") || "Aucun"}
              </Text>
              <Text>
                Missions :{" "}
                {details.data.missions
                  .map((mission) => `${mission.title} (${mission.status})`)
                  .join(", ") || "Aucune"}
              </Text>
              <Text>
                Historique :{" "}
                {details.data.interactions
                  .map(
                    (interaction) =>
                      `${interaction.subject} — ${new Date(interaction.occurredAt).toLocaleDateString("fr-FR")}`,
                  )
                  .join("; ") || "Aucun échange lié"}
              </Text>
            </>
          )}
        </section>
      )}
    </ScreenFrame>
  );
}

interface Employee {
  id: string;
  displayName: string;
  workEmail: string;
  contractType: string;
  weeklyContractMinutes: number;
  status: string;
}

function Employees({
  getAccessToken,
  roles,
  setMessage,
}: {
  getAccessToken: () => Promise<string>;
  roles: readonly string[];
  setMessage: (message: string) => void;
}) {
  const [refresh, setRefresh] = useState(0);
  const { data, error, loading } = useResource<readonly Employee[]>(
    `/employees?refresh=${refresh}`,
    getAccessToken,
  );
  const [displayName, setDisplayName] = useState("");
  const [workEmail, setWorkEmail] = useState("");
  const [contractType, setContractType] = useState("");
  const [employmentStart, setEmploymentStart] = useState("");
  const [weeklyHours, setWeeklyHours] = useState("40");
  const canCreate = roles.includes("RH") || roles.includes("Administrator");

  async function createEmployee(event: FormEvent) {
    event.preventDefault();
    try {
      await apiRequest("/employees", getAccessToken, {
        method: "POST",
        body: JSON.stringify({
          displayName,
          workEmail,
          employmentStart,
          contractType,
          weeklyContractMinutes: Math.round(Number(weeklyHours) * 60),
          status: "ACTIVE",
        }),
      });
      setDisplayName("");
      setWorkEmail("");
      setContractType("");
      setRefresh((value) => value + 1);
      setMessage("Fiche collaborateur créée.");
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : "Création impossible.");
    }
  }

  return (
    <ScreenFrame title="Collaborateurs">
      <ResourceState loading={loading} error={error} />
      {canCreate && (
        <form className="inline-form" onSubmit={(event) => void createEmployee(event)}>
          <Field label="Nom affiché">
            <Input
              value={displayName}
              onChange={(_, data) => setDisplayName(data.value)}
              required
              maxLength={200}
            />
          </Field>
          <Field label="Courriel professionnel">
            <Input
              type="email"
              value={workEmail}
              onChange={(_, data) => setWorkEmail(data.value)}
              required
              maxLength={254}
            />
          </Field>
          <Field label="Contrat">
            <Input
              value={contractType}
              onChange={(_, data) => setContractType(data.value)}
              required
              maxLength={80}
            />
          </Field>
          <Field label="Date d’entrée">
            <Input
              type="date"
              value={employmentStart}
              onChange={(_, data) => setEmploymentStart(data.value)}
              required
            />
          </Field>
          <Field label="Heures contractuelles par semaine">
            <Input
              type="number"
              min={1}
              max={168}
              step={0.25}
              value={weeklyHours}
              onChange={(_, data) => setWeeklyHours(data.value)}
              required
            />
          </Field>
          <Button appearance="primary" type="submit">
            Créer une fiche
          </Button>
        </form>
      )}
      <DataTable
        headers={[
          "Collaborateur",
          "Courriel professionnel",
          "Contrat",
          "Temps hebdomadaire",
          "Statut",
        ]}
      >
        {data?.map((employee) => (
          <tr key={employee.id}>
            <td>{employee.displayName}</td>
            <td>{employee.workEmail}</td>
            <td>{employee.contractType}</td>
            <td>{Math.floor(employee.weeklyContractMinutes / 60)} h</td>
            <td>{employee.status}</td>
          </tr>
        ))}
      </DataTable>
      <Text>Les rémunérations de référence ne sont pas incluses dans cette vue.</Text>
    </ScreenFrame>
  );
}

interface Mission {
  id: string;
  title: string;
  clientName: string;
  startsOn: string;
  endsOn: string | null;
  status: string;
}

function Missions({
  getAccessToken,
  setMessage,
}: {
  getAccessToken: () => Promise<string>;
  setMessage: (message: string) => void;
}) {
  const { data, error, loading } = useResource<readonly Mission[]>("/missions", getAccessToken);
  const [period, setPeriod] = useState(new Date().toISOString().slice(0, 7));
  const [selectedMission, setSelectedMission] = useState("");
  async function exportSummary(format: "csv" | "pdf", setMessage: (message: string) => void) {
    if (!selectedMission) return;
    try {
      await downloadFile(
        `/missions/${selectedMission}/summary?period=${encodeURIComponent(period)}&format=${format}`,
        getAccessToken,
      );
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : "Export impossible.");
    }
  }
  return (
    <ScreenFrame title="Missions et récapitulatifs">
      <div className="inline-form">
        <Field label="Mois">
          <Input type="month" value={period} onChange={(_, value) => setPeriod(value.value)} />
        </Field>
        <Field label="Mission">
          <Select value={selectedMission} onChange={(_, value) => setSelectedMission(value.value)}>
            <Option value="">Sélectionnez une mission</Option>
            {data?.map((mission) => (
              <Option
                value={mission.id}
                key={mission.id}
                text={`${mission.title} — ${mission.clientName}`}
              >
                {mission.title} — {mission.clientName}
              </Option>
            ))}
          </Select>
        </Field>
        <Button onClick={() => void exportSummary("csv", setMessage)} disabled={!selectedMission}>
          Exporter CSV
        </Button>
        <Button onClick={() => void exportSummary("pdf", setMessage)} disabled={!selectedMission}>
          Exporter PDF
        </Button>
      </div>
      <ResourceState loading={loading} error={error} />
      <DataTable headers={["Mission", "Client", "Début", "Fin", "Statut"]}>
        {data?.map((mission) => (
          <tr key={mission.id}>
            <td>{mission.title}</td>
            <td>{mission.clientName}</td>
            <td>{mission.startsOn}</td>
            <td>{mission.endsOn ?? "—"}</td>
            <td>{mission.status}</td>
          </tr>
        ))}
      </DataTable>
      <Text>Les exports sont préparatoires et ne constituent pas une facture définitive.</Text>
    </ScreenFrame>
  );
}

function Payslips({
  getAccessToken,
  setMessage,
}: {
  getAccessToken: () => Promise<string>;
  setMessage: (message: string) => void;
}) {
  const { data, error, loading } = useResource<
    readonly { id: string; number: string; issuedAt: string; period: string }[]
  >("/payslips", getAccessToken);

  return (
    <ScreenFrame title="Mes documents de paie">
      <ResourceState loading={loading} error={error} />
      <DataTable headers={["Période", "Référence", "Date", "Document"]}>
        {data?.map((payslip) => (
          <tr key={payslip.id}>
            <td>{payslip.period}</td>
            <td>{payslip.number}</td>
            <td>{new Date(payslip.issuedAt).toLocaleDateString("fr-FR")}</td>
            <td>
              <Button
                size="small"
                onClick={async () => {
                  try {
                    const signed = await apiRequest<{ url: string }>(
                      `/payslips/${payslip.id}/download`,
                      getAccessToken,
                    );
                    const anchor = document.createElement("a");
                    anchor.href = signed.url;
                    anchor.download = `${payslip.number}.pdf`;
                    anchor.rel = "noopener noreferrer";
                    anchor.click();
                  } catch (cause) {
                    setMessage(
                      cause instanceof Error ? cause.message : "Téléchargement impossible.",
                    );
                  }
                }}
              >
                Télécharger
              </Button>
            </td>
          </tr>
        ))}
      </DataTable>
      <MessageBar intent="warning">
        <MessageBarBody>
          Les documents de cette version sont des préparations de paie, pas des bulletins légaux.
        </MessageBarBody>
      </MessageBar>
    </ScreenFrame>
  );
}

function TimeTracking({
  getAccessToken,
  setMessage,
}: {
  getAccessToken: () => Promise<string>;
  setMessage: (message: string) => void;
}) {
  const { data, error, loading } = useResource<
    readonly {
      id: string;
      type: string;
      occurredAt: string;
      approval: string;
      employeeId: string;
      canDecide: boolean;
    }[]
  >("/time-events", getAccessToken);
  const [correctionId, setCorrectionId] = useState("");
  const [correctionReason, setCorrectionReason] = useState("");
  const [correctionAt, setCorrectionAt] = useState("");
  const firstDayOfMonth = `${new Date().toISOString().slice(0, 7)}-01`;
  const [reportFrom, setReportFrom] = useState(firstDayOfMonth);
  const [reportTo, setReportTo] = useState(new Date().toISOString().slice(0, 10));

  async function punch(type: string) {
    try {
      await apiRequest("/time-events", getAccessToken, {
        method: "POST",
        body: JSON.stringify({ type, occurredAt: new Date().toISOString() }),
      });
      setMessage("Pointage enregistré.");
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : "Pointage impossible.");
    }
  }

  async function decide(id: string, decision: "APPROVED" | "REJECTED") {
    try {
      await apiRequest(`/time-events/${id}/decision`, getAccessToken, {
        method: "PATCH",
        body: JSON.stringify({ decision }),
      });
      setMessage(decision === "APPROVED" ? "Pointage validé." : "Pointage refusé.");
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : "Décision impossible.");
    }
  }

  async function correct(event: FormEvent) {
    event.preventDefault();
    try {
      await apiRequest("/time-events", getAccessToken, {
        method: "POST",
        body: JSON.stringify({
          type: correctionId,
          occurredAt: new Date(correctionAt).toISOString(),
          correctionReason,
        }),
      });
      setMessage("Correction de pointage transmise pour validation.");
      setCorrectionReason("");
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : "Correction impossible.");
    }
  }

  async function exportTimesheet(format: "csv" | "pdf") {
    try {
      await downloadFile(
        `/exports/timesheets?from=${encodeURIComponent(reportFrom)}&to=${encodeURIComponent(reportTo)}&format=${format}`,
        getAccessToken,
      );
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : "Export impossible.");
    }
  }

  return (
    <ScreenFrame title="Pointage et temps">
      <div className="button-row">
        {(
          [
            ["ARRIVAL", "Arrivée"],
            ["BREAK_START", "Début de pause"],
            ["BREAK_END", "Reprise"],
            ["DEPARTURE", "Départ"],
          ] as const
        ).map(([type, label]) => (
          <Button key={type} onClick={() => void punch(type)}>
            {label}
          </Button>
        ))}
      </div>
      <form className="inline-form" onSubmit={(event) => void correct(event)}>
        <Field label="Type de correction">
          <Select value={correctionId} onChange={(_, data) => setCorrectionId(data.value)} required>
            <Option value="ARRIVAL">Arrivée</Option>
            <Option value="BREAK_START">Début de pause</Option>
            <Option value="BREAK_END">Reprise</Option>
            <Option value="DEPARTURE">Départ</Option>
          </Select>
        </Field>
        <Field label="Date et heure corrigées">
          <Input
            type="datetime-local"
            value={correctionAt}
            onChange={(_, data) => setCorrectionAt(data.value)}
            required
          />
        </Field>
        <Field label="Motif de correction">
          <Input
            value={correctionReason}
            onChange={(_, data) => setCorrectionReason(data.value)}
            required
            minLength={5}
          />
        </Field>
        <Button type="submit">Soumettre une correction</Button>
      </form>
      <div className="inline-form">
        <Field label="Export du">
          <Input type="date" value={reportFrom} onChange={(_, data) => setReportFrom(data.value)} />
        </Field>
        <Field label="Au">
          <Input type="date" value={reportTo} onChange={(_, data) => setReportTo(data.value)} />
        </Field>
        <Button onClick={() => void exportTimesheet("csv")}>Exporter CSV</Button>
        <Button onClick={() => void exportTimesheet("pdf")}>Exporter PDF</Button>
      </div>
      <ResourceState loading={loading} error={error} />
      <DataTable headers={["Collaborateur", "Type", "Horodatage", "Validation", "Décision"]}>
        {data?.map((event) => (
          <tr key={event.id}>
            <td>{event.employeeId ?? "Moi"}</td>
            <td>{event.type}</td>
            <td>{new Date(event.occurredAt).toLocaleString("fr-FR")}</td>
            <td>{event.approval}</td>
            <td>
              {event.approval === "PENDING" && event.canDecide && (
                <div className="button-row">
                  <Button size="small" onClick={() => void decide(event.id, "APPROVED")}>
                    Valider
                  </Button>
                  <Button size="small" onClick={() => void decide(event.id, "REJECTED")}>
                    Refuser
                  </Button>
                </div>
              )}
            </td>
          </tr>
        ))}
      </DataTable>
      <Text>
        Les seuils d’heures supplémentaires dépendent des paramètres approuvés par l’administrateur.
      </Text>
    </ScreenFrame>
  );
}

interface Absence {
  id: string;
  employeeId: string;
  absenceTypeId: string;
  startsAt: string;
  endsAt: string;
  reason: string | null;
  state: string;
  canDecide: boolean;
}

function Absences({
  getAccessToken,
  setMessage,
}: {
  getAccessToken: () => Promise<string>;
  setMessage: (message: string) => void;
}) {
  const { data, error, loading } = useResource<readonly Absence[]>("/absences", getAccessToken);
  const types = useResource<readonly { id: string; label: string }[]>(
    "/absence-types",
    getAccessToken,
  );
  const balances = useResource<
    readonly { absenceTypeId: string; label: string; balanceMinutes: number }[]
  >("/leave-balances", getAccessToken);
  const [absenceTypeId, setAbsenceTypeId] = useState("");
  const [startsAt, setStartsAt] = useState("");
  const [endsAt, setEndsAt] = useState("");

  async function requestAbsence(event: FormEvent) {
    event.preventDefault();
    try {
      await apiRequest("/absences", getAccessToken, {
        method: "POST",
        body: JSON.stringify({
          absenceTypeId,
          startsAt: new Date(startsAt).toISOString(),
          endsAt: new Date(endsAt).toISOString(),
        }),
      });
      setMessage("Demande d’absence enregistrée.");
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : "Demande impossible.");
    }
  }

  async function decide(id: string, decision: "APPROVED" | "REJECTED") {
    try {
      await apiRequest(`/absences/${id}/decision`, getAccessToken, {
        method: "PATCH",
        body: JSON.stringify({ decision }),
      });
      setMessage(decision === "APPROVED" ? "Absence validée." : "Absence refusée.");
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : "Décision impossible.");
    }
  }

  return (
    <ScreenFrame title="Congés et absences">
      <form className="inline-form" onSubmit={(event) => void requestAbsence(event)}>
        <Field label="Type d’absence">
          <Select
            value={absenceTypeId}
            onChange={(_, value) => setAbsenceTypeId(value.value)}
            required
          >
            {types.data?.map((type) => (
              <Option value={type.id} key={type.id} text={type.label}>
                {type.label}
              </Option>
            ))}
          </Select>
        </Field>
        <Field label="Début">
          <Input
            type="datetime-local"
            value={startsAt}
            onChange={(_, value) => setStartsAt(value.value)}
            required
          />
        </Field>
        <Field label="Fin">
          <Input
            type="datetime-local"
            value={endsAt}
            onChange={(_, value) => setEndsAt(value.value)}
            required
          />
        </Field>
        <Button appearance="primary" type="submit">
          Demander
        </Button>
      </form>
      <ResourceState loading={loading || types.loading} error={error || types.error} />
      <DataTable headers={["Collaborateur", "Début", "Fin", "État", "Type", "Décision"]}>
        {data?.map((absence) => (
          <tr key={absence.id}>
            <td>{absence.employeeId}</td>
            <td>{new Date(absence.startsAt).toLocaleDateString("fr-FR")}</td>
            <td>{new Date(absence.endsAt).toLocaleDateString("fr-FR")}</td>
            <td>{absence.state}</td>
            <td>{absence.absenceTypeId}</td>
            <td>
              {absence.state === "PENDING" && absence.canDecide && (
                <div className="button-row">
                  <Button size="small" onClick={() => void decide(absence.id, "APPROVED")}>
                    Valider
                  </Button>
                  <Button size="small" onClick={() => void decide(absence.id, "REJECTED")}>
                    Refuser
                  </Button>
                </div>
              )}
            </td>
          </tr>
        ))}
      </DataTable>
      <Title2>Soldes disponibles</Title2>
      <DataTable headers={["Type", "Solde (minutes)"]}>
        {balances.data?.map((balance) => (
          <tr key={balance.absenceTypeId}>
            <td>{balance.label}</td>
            <td>{balance.balanceMinutes}</td>
          </tr>
        ))}
      </DataTable>
    </ScreenFrame>
  );
}

function Payroll({
  getAccessToken,
  roles,
  setMessage,
}: {
  getAccessToken: () => Promise<string>;
  roles: readonly string[];
  setMessage: (message: string) => void;
}) {
  const [period, setPeriod] = useState(new Date().toISOString().slice(0, 7));
  const [readiness, setReadiness] = useState<{ ready: boolean; anomalies: readonly string[] }>();
  const [loading, setLoading] = useState(false);
  const canIssue = roles.includes("Paie") || roles.includes("Administrator");
  const employees = useResource<readonly Employee[]>("/employees", getAccessToken);
  const [employeeId, setEmployeeId] = useState("");
  const [workedMinutes, setWorkedMinutes] = useState("");
  const [absenceMinutes, setAbsenceMinutes] = useState("");

  async function checkReadiness() {
    setLoading(true);
    try {
      setReadiness(await apiRequest(`/payroll/periods/${period}/readiness`, getAccessToken));
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : "Vérification impossible.");
    } finally {
      setLoading(false);
    }
  }

  async function issue() {
    try {
      const result = await apiRequest<{ issued: readonly { payslipId: string }[] }>(
        `/payroll/periods/${period}/payslips`,
        getAccessToken,
        { method: "POST" },
      );
      setMessage(`${result.issued.length} document(s) de préparation créé(s).`);
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : "Émission bloquée.");
    }
  }

  async function initializePeriod() {
    try {
      await apiRequest("/payroll/periods", getAccessToken, {
        method: "POST",
        body: JSON.stringify({ period }),
      });
      setMessage(`Période ${period} initialisée pour les collaborateurs actifs.`);
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : "Initialisation impossible.");
    }
  }

  async function validatePayrollItem(event: FormEvent) {
    event.preventDefault();
    try {
      await apiRequest(`/payroll/periods/${period}/items`, getAccessToken, {
        method: "POST",
        body: JSON.stringify({
          employeeId,
          workedMinutes: Number(workedMinutes),
          absenceMinutes: Number(absenceMinutes),
        }),
      });
      setMessage("Éléments mensuels enregistrés et validés par le rôle Paie.");
      setReadiness(undefined);
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : "Enregistrement impossible.");
    }
  }

  return (
    <ScreenFrame title="Préparation de paie">
      <Field label="Période">
        <Input type="month" value={period} onChange={(_, data) => setPeriod(data.value)} />
      </Field>
      <div className="button-row">
        {canIssue && (
          <Button onClick={() => void initializePeriod()}>Initialiser la période</Button>
        )}
        <Button onClick={() => void checkReadiness()} disabled={loading}>
          Vérifier les anomalies
        </Button>
        {canIssue && (
          <Button
            appearance="primary"
            onClick={() => void issue()}
            disabled={!readiness?.ready || loading}
          >
            Générer les documents de préparation
          </Button>
        )}
      </div>
      {canIssue && (
        <form className="inline-form" onSubmit={(event) => void validatePayrollItem(event)}>
          <Field label="Collaborateur">
            <Select value={employeeId} onChange={(_, data) => setEmployeeId(data.value)} required>
              {employees.data?.map((employee) => (
                <Option value={employee.id} key={employee.id} text={employee.displayName}>
                  {employee.displayName}
                </Option>
              ))}
            </Select>
          </Field>
          <Field label="Temps travaillé validé (minutes)">
            <Input
              type="number"
              min={0}
              step={1}
              value={workedMinutes}
              onChange={(_, data) => setWorkedMinutes(data.value)}
              required
            />
          </Field>
          <Field label="Absence validée (minutes)">
            <Input
              type="number"
              min={0}
              step={1}
              value={absenceMinutes}
              onChange={(_, data) => setAbsenceMinutes(data.value)}
              required
            />
          </Field>
          <Button type="submit">Valider les éléments Paie</Button>
        </form>
      )}
      {loading && <Spinner label="Vérification…" />}
      {readiness && (
        <Card>
          <CardHeader
            header={<Title2>{readiness.ready ? "Contrôles réussis" : "Émission bloquée"}</Title2>}
          />
          {readiness.anomalies.map((anomaly) => (
            <Text key={anomaly} block>
              {anomaly}
            </Text>
          ))}
        </Card>
      )}
      <MessageBar intent="warning">
        <MessageBarBody>
          Ce document prépare les éléments de paie; il ne constitue pas un bulletin légal. Faites
          valider les règles par un professionnel de la paie de votre pays.
        </MessageBarBody>
      </MessageBar>
    </ScreenFrame>
  );
}

function Administration({ roles }: { roles: readonly string[] }) {
  return (
    <ScreenFrame title="Administration et sécurité">
      <Card>
        <CardHeader header={<Title2>Rôles actifs</Title2>} />
        <Text>{roles.join(", ") || "Aucun rôle attribué"}</Text>
      </Card>
      <Card>
        <CardHeader header={<Title2>Règles de paie</Title2>} />
        <Text>
          Les règles doivent être versionnées avec leur source et leur date d’effet. Une validation
          humaine est obligatoire avant toute génération. Aucun taux légal n’est fourni par défaut.
        </Text>
      </Card>
    </ScreenFrame>
  );
}

function DataTable({ headers, children }: { headers: readonly string[]; children: ReactNode }) {
  return (
    <div className="table-scroll">
      <table>
        <thead>
          <tr>
            {headers.map((header) => (
              <th key={header}>{header}</th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}
