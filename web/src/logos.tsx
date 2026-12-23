// Logos des types de service (Simple Icons, licence CC0). Slack et AWS n'y figurent plus :
// une icône neutre les remplace.
import { siPostgresql, siMysql, siMariadb, siOvh, siScaleway, siGithub, siGmail, siNotion, siOpenapiinitiative, siModelcontextprotocol } from "simple-icons";
import { CloudIcon, FolderOpenIcon, HashIcon, MailIcon, type LucideIcon } from "lucide-react";

type Brand = { path: string; hex: string };
const BRANDS: Record<string, Brand> = {
  postgres: siPostgresql, mysql: siMysql, mariadb: siMariadb, ovh: siOvh, scaleway: siScaleway,
  github: siGithub, google: siGmail, notion: siNotion, openapi: siOpenapiinitiative, mcp: siModelcontextprotocol,
};
const PLAIN: Record<string, LucideIcon> = { smtp: MailIcon, s3: FolderOpenIcon, aws: CloudIcon, slack: HashIcon };

/** Couleur trop sombre pour le thème sombre : on suit la couleur du texte. */
function dark(hex: string) {
  const n = parseInt(hex, 16);
  return 0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255) < 60;
}

export function Logo({ id, size = 22 }: { id: string; size?: number }) {
  const brand = BRANDS[id];
  if (brand)
    return <svg role="img" aria-hidden width={size} height={size} viewBox="0 0 24 24" fill={dark(brand.hex) ? "currentColor" : "#" + brand.hex}><path d={brand.path} /></svg>;
  const Plain = PLAIN[id] ?? CloudIcon;
  return <Plain aria-hidden width={size} height={size} />;
}
