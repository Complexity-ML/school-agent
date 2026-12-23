use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// Type de donnée qui circule sur un fil. Chaque type a sa couleur sur le canevas.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum PortType {
    /// Un événement (webhook reçu, horaire déclenché, ligne insérée…).
    Event,
    /// Un ou plusieurs fichiers.
    File,
    /// Des lignes de table.
    Table,
    /// Un message d'agent (texte + métadonnées).
    Message,
    /// Une carte prêtée à un agent comme outil : rien ne circule, l'agent décide s'il s'en sert.
    Tool,
}

/// Entrée de la carte Agent où se branchent ses outils.
pub const TOOLS_PORT: &str = "tools";

impl PortType {
    pub const ALL: [PortType; 5] = [PortType::Event, PortType::File, PortType::Table, PortType::Message, PortType::Tool];

    /// Couleur du fil, alignée sur les maquettes.
    pub fn color(self) -> &'static str {
        match self {
            PortType::Event => "#9A6406",
            PortType::File => "#2457C5",
            PortType::Table => "#0B7A5C",
            PortType::Message => "#6A3FC4",
            PortType::Tool => "#C2417A",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            PortType::Event => "Événement",
            PortType::File => "Fichier",
            PortType::Table => "Table",
            PortType::Message => "Message d'agent",
            PortType::Tool => "Outil d'agent",
        }
    }
}

/// Résultat de la vérification d'un fil entre une sortie et une entrée.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "status", rename_all = "snake_case")]
#[ts(export)]
pub enum WireCheck {
    Ok,
    Incompatible {
        /// Explication lisible, affichée sur le canevas.
        reason: String,
        /// Carte du catalogue qui fait le pont entre les deux types, s'il y en a une.
        bridge: Option<String>,
    },
}

/// Carte pont proposée quand on relie deux types incompatibles : elle a une entrée du
/// type de départ et une sortie du type d'arrivée.
/// School Agent n'en a pas : ses cartes logiques (condition, validation, sélection de champs)
/// prennent et rendent des événements, comme les cartes Minecraft.
pub fn bridge_for(_from: PortType, _to: PortType) -> Option<&'static str> {
    None
}

/// Vérifie qu'on peut relier une sortie de type `from` à une entrée de type `to`.
pub fn check_wire(from: PortType, to: PortType) -> WireCheck {
    if from == to {
        return WireCheck::Ok;
    }
    WireCheck::Incompatible {
        reason: format!(
            "Une sortie « {} » ne peut pas entrer dans une entrée « {} ».",
            from.label(),
            to.label()
        ),
        bridge: bridge_for(from, to).map(str::to_owned),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn same_type_is_ok() {
        for t in PortType::ALL {
            assert_eq!(check_wire(t, t), WireCheck::Ok);
        }
    }

    #[test]
    fn mismatches_are_incompatible() {
        for a in PortType::ALL {
            for b in PortType::ALL {
                if a != b {
                    assert!(matches!(check_wire(a, b), WireCheck::Incompatible { .. }), "{a:?}->{b:?}");
                }
            }
        }
    }

    #[test]
    fn bridges_really_bridge() {
        for a in PortType::ALL {
            for b in PortType::ALL {
                if let Some(id) = bridge_for(a, b) {
                    let card = crate::catalog::find(id).unwrap_or_else(|| panic!("bridge {id} missing"));
                    assert!(card.inputs.iter().any(|p| p.port_type == a), "{id} has no {a:?} input");
                    assert!(card.outputs.iter().any(|p| p.port_type == b), "{id} has no {b:?} output");
                }
            }
        }
    }
}
