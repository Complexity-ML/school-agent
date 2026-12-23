//! Chiffrement des clés de service stockées en base (ChaCha20-Poly1305).
//! La clé vient de SCHOOL_AGENT_SECRET_KEY : sans elle, aucun jeton n'est enregistré.
use anyhow::{ensure, Context, Result};
use chacha20poly1305::{aead::Aead, ChaCha20Poly1305, Key, KeyInit, Nonce};
use sha2::{Digest, Sha256};

fn cipher() -> Result<ChaCha20Poly1305> {
    let raw = std::env::var("SCHOOL_AGENT_SECRET_KEY").unwrap_or_default();
    ensure!(
        raw.len() >= 32,
        "Clé de chiffrement absente : définissez SCHOOL_AGENT_SECRET_KEY (32 caractères ou plus) sur le serveur"
    );
    let key: [u8; 32] = Sha256::digest(raw.as_bytes()).into();
    Ok(ChaCha20Poly1305::new(&Key::from(key)))
}

pub fn seal(plain: &str) -> Result<Vec<u8>> {
    let nonce: [u8; 12] = rand::random();
    let mut out = nonce.to_vec();
    out.extend(
        cipher()?
            .encrypt(&Nonce::from(nonce), plain.as_bytes())
            .map_err(|_| anyhow::anyhow!("Chiffrement impossible"))?,
    );
    Ok(out)
}

pub fn open(sealed: &[u8]) -> Result<String> {
    ensure!(sealed.len() > 12, "Clé chiffrée invalide");
    let plain = cipher()?
        .decrypt(
            &Nonce::from(<[u8; 12]>::try_from(&sealed[..12])?),
            &sealed[12..],
        )
        .map_err(|_| anyhow::anyhow!("Clé illisible : SCHOOL_AGENT_SECRET_KEY a changé ?"))?;
    String::from_utf8(plain).context("Clé chiffrée invalide")
}

#[cfg(test)]
mod tests {
    #[test]
    fn round_trip() {
        std::env::set_var("SCHOOL_AGENT_SECRET_KEY", "0123456789abcdef0123456789abcdef");
        let s = super::seal("jeton").unwrap();
        assert_eq!(super::open(&s).unwrap(), "jeton");
    }
}
