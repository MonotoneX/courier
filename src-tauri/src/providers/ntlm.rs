//! Pure-Rust NTLMv2 (MS-NLMP) HTTP authentication helper for on-premise Exchange EWS.
//!
//! Implements Type 1 (NEGOTIATE_MESSAGE), Type 2 (CHALLENGE_MESSAGE) parsing,
//! and Type 3 (AUTHENTICATE_MESSAGE) NTLMv2 response generation with zero external crypto crates.

use anyhow::{Result, bail};
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use chrono::Utc;

const NTLMSSP_SIGNATURE: &[u8; 8] = b"NTLMSSP\0";

// MS-NLMP Negotiate Flags
const FLAG_UNICODE: u32 = 0x0000_0001;
const FLAG_OEM: u32 = 0x0000_0002;
const FLAG_REQUEST_TARGET: u32 = 0x0000_0004;
const FLAG_NTLM: u32 = 0x0000_0200;
const FLAG_ALWAYS_SIGN: u32 = 0x0000_8000;
const FLAG_EXTENDED_SESSIONSECURITY: u32 = 0x0008_0000;
const FLAG_TARGET_INFO: u32 = 0x0080_0000;
const FLAG_128: u32 = 0x2000_0000;
const FLAG_56: u32 = 0x8000_0000;

// AV_PAIR IDs
const MSV_AV_EOL: u16 = 0x0000;
const MSV_AV_TIMESTAMP: u16 = 0x0007;

/// Builds a Base64-encoded NTLM Type 1 (NEGOTIATE_MESSAGE) token.
pub fn build_type1_message_b64() -> String {
    let flags: u32 = FLAG_UNICODE
        | FLAG_REQUEST_TARGET
        | FLAG_NTLM
        | FLAG_ALWAYS_SIGN
        | FLAG_EXTENDED_SESSIONSECURITY
        | FLAG_128
        | FLAG_56;

    let mut msg = Vec::with_capacity(32);
    msg.extend_from_slice(NTLMSSP_SIGNATURE);
    msg.extend_from_slice(&1u32.to_le_bytes()); // MessageType = 1
    msg.extend_from_slice(&flags.to_le_bytes());
    msg.extend_from_slice(&[0u8; 8]); // DomainNameFields (empty)
    msg.extend_from_slice(&[0u8; 8]); // WorkstationFields (empty)
    STANDARD.encode(msg)
}

/// Splits a username into `(domain, user)`.
///
/// - `CORP\jdoe` -> `("CORP", "jdoe")`
/// - `jdoe@corp.com` -> `("", "jdoe@corp.com")` (UPN format; domain stays empty per MS-NLMP)
/// - `jdoe` -> `("", "jdoe")`
pub fn split_domain_user(raw_username: &str) -> (&str, &str) {
    let trimmed = raw_username.trim();
    if let Some((domain, user)) = trimmed.split_once('\\') {
        (domain.trim(), user.trim())
    } else {
        ("", trimmed)
    }
}

/// Parses a Base64-encoded NTLM Type 2 (CHALLENGE_MESSAGE) and builds a Base64-encoded
/// NTLMv2 Type 3 (AUTHENTICATE_MESSAGE).
pub fn build_type3_message_b64(
    type2_b64: &str,
    raw_username: &str,
    password: &str,
) -> Result<String> {
    let type2 = STANDARD
        .decode(type2_b64.trim())
        .map_err(|e| anyhow::anyhow!("invalid base64 in NTLM Type 2 challenge: {e}"))?;
    let client_challenge: [u8; 8] = rand::random();
    let now_filetime = current_windows_filetime();
    let type3 = build_type3_message_bytes(
        &type2,
        raw_username,
        password,
        client_challenge,
        now_filetime,
    )?;
    Ok(STANDARD.encode(type3))
}

fn build_type3_message_bytes(
    type2: &[u8],
    raw_username: &str,
    password: &str,
    client_challenge: [u8; 8],
    fallback_filetime: u64,
) -> Result<Vec<u8>> {
    if type2.len() < 32 || &type2[0..8] != NTLMSSP_SIGNATURE {
        bail!("invalid NTLM Type 2 challenge header");
    }
    let msg_type = read_u32_le(type2, 8)?;
    if msg_type != 2 {
        bail!("unexpected NTLM message type {msg_type} (expected 2)");
    }

    let server_flags = read_u32_le(type2, 20)?;
    let mut server_challenge = [0u8; 8];
    server_challenge.copy_from_slice(&type2[24..32]);

    let target_info = if (server_flags & FLAG_TARGET_INFO) != 0 && type2.len() >= 48 {
        let len = read_u16_le(type2, 40)? as usize;
        let offset = read_u32_le(type2, 44)? as usize;
        if len > 0 && offset.checked_add(len).is_some_and(|end| end <= type2.len()) {
            type2[offset..offset + len].to_vec()
        } else {
            Vec::new()
        }
    } else {
        Vec::new()
    };

    let av_timestamp = extract_av_timestamp(&target_info);
    let timestamp = av_timestamp.unwrap_or(fallback_filetime);

    let (domain, user) = split_domain_user(raw_username);

    // NTOWFv2(password, user, domain) = HMAC_MD5(MD4(UTF16LE(password)), UTF16LE(UPPER(user) + domain))
    let response_key_nt = ntowfv2(password, user, domain);

    // Build NTLMv2 client blob (`temp` in MS-NLMP §3.3.2)
    let mut temp = Vec::with_capacity(28 + target_info.len() + 8);
    temp.push(1); // RespType
    temp.push(1); // HiRespType
    temp.extend_from_slice(&0u16.to_le_bytes()); // Reserved1
    temp.extend_from_slice(&0u32.to_le_bytes()); // Reserved2
    temp.extend_from_slice(&timestamp.to_le_bytes());
    temp.extend_from_slice(&client_challenge);
    temp.extend_from_slice(&0u32.to_le_bytes()); // Reserved3
    if target_info.is_empty() {
        temp.extend_from_slice(&0u32.to_le_bytes()); // MsvAvEOL
    } else {
        temp.extend_from_slice(&target_info);
    }
    temp.extend_from_slice(&0u32.to_le_bytes()); // Reserved4

    // NTProofStr = HMAC_MD5(ResponseKeyNT, ServerChallenge || temp)
    let mut nt_input = Vec::with_capacity(8 + temp.len());
    nt_input.extend_from_slice(&server_challenge);
    nt_input.extend_from_slice(&temp);
    let nt_proof_str = hmac_md5(&response_key_nt, &nt_input);

    let mut nt_challenge_response = Vec::with_capacity(16 + temp.len());
    nt_challenge_response.extend_from_slice(&nt_proof_str);
    nt_challenge_response.extend_from_slice(&temp);

    // Per MS-NLMP §3.3.2: if MsvAvTimestamp is present in TargetInfo, LMv2 response MUST be 24 zero bytes.
    let lm_challenge_response = if av_timestamp.is_some() {
        vec![0u8; 24]
    } else {
        let mut lm_input = [0u8; 16];
        lm_input[..8].copy_from_slice(&server_challenge);
        lm_input[8..16].copy_from_slice(&client_challenge);
        let lm_hash = hmac_md5(&response_key_nt, &lm_input);
        let mut lm = Vec::with_capacity(24);
        lm.extend_from_slice(&lm_hash);
        lm.extend_from_slice(&client_challenge);
        lm
    };

    let use_unicode = (server_flags & FLAG_UNICODE) != 0;
    let domain_bytes = encode_ntlm_str(domain, use_unicode);
    let user_bytes = encode_ntlm_str(user, use_unicode);
    let workstation_bytes = encode_ntlm_str("COURIER", use_unicode);

    let mut resp_flags = FLAG_NTLM;
    if use_unicode {
        resp_flags |= FLAG_UNICODE;
    } else {
        resp_flags |= FLAG_OEM;
    }
    if (server_flags & FLAG_EXTENDED_SESSIONSECURITY) != 0 {
        resp_flags |= FLAG_EXTENDED_SESSIONSECURITY;
    }
    if (server_flags & FLAG_ALWAYS_SIGN) != 0 {
        resp_flags |= FLAG_ALWAYS_SIGN;
    }
    if !target_info.is_empty() {
        resp_flags |= FLAG_TARGET_INFO;
    }

    // Header is 64 bytes (no Version field)
    let header_len = 64usize;
    let domain_offset = header_len;
    let user_offset = domain_offset + domain_bytes.len();
    let workstation_offset = user_offset + user_bytes.len();
    let lm_offset = workstation_offset + workstation_bytes.len();
    let nt_offset = lm_offset + lm_challenge_response.len();
    let end_offset = nt_offset + nt_challenge_response.len();

    let mut msg = Vec::with_capacity(end_offset);
    msg.extend_from_slice(NTLMSSP_SIGNATURE);
    msg.extend_from_slice(&3u32.to_le_bytes()); // MessageType = 3
    push_sec_buf(&mut msg, lm_challenge_response.len(), lm_offset);
    push_sec_buf(&mut msg, nt_challenge_response.len(), nt_offset);
    push_sec_buf(&mut msg, domain_bytes.len(), domain_offset);
    push_sec_buf(&mut msg, user_bytes.len(), user_offset);
    push_sec_buf(&mut msg, workstation_bytes.len(), workstation_offset);
    push_sec_buf(&mut msg, 0, end_offset); // EncryptedRandomSessionKey (empty)
    msg.extend_from_slice(&resp_flags.to_le_bytes());

    msg.extend_from_slice(&domain_bytes);
    msg.extend_from_slice(&user_bytes);
    msg.extend_from_slice(&workstation_bytes);
    msg.extend_from_slice(&lm_challenge_response);
    msg.extend_from_slice(&nt_challenge_response);

    Ok(msg)
}

fn ntowfv2(password: &str, user: &str, domain: &str) -> [u8; 16] {
    let pw_hash = md4(&utf16le(password));
    let mut user_dom = user.to_uppercase();
    user_dom.push_str(domain);
    hmac_md5(&pw_hash, &utf16le(&user_dom))
}

fn extract_av_timestamp(target_info: &[u8]) -> Option<u64> {
    let mut pos = 0;
    while pos + 4 <= target_info.len() {
        let av_id = u16::from_le_bytes([target_info[pos], target_info[pos + 1]]);
        let av_len = u16::from_le_bytes([target_info[pos + 2], target_info[pos + 3]]) as usize;
        pos += 4;
        if av_id == MSV_AV_EOL {
            break;
        }
        if pos + av_len > target_info.len() {
            break;
        }
        if av_id == MSV_AV_TIMESTAMP && av_len == 8 {
            let mut bytes = [0u8; 8];
            bytes.copy_from_slice(&target_info[pos..pos + 8]);
            return Some(u64::from_le_bytes(bytes));
        }
        pos += av_len;
    }
    None
}

fn current_windows_filetime() -> u64 {
    // 100-nanosecond intervals since 1601-01-01
    let unix_secs = Utc::now().timestamp().max(0) as u64;
    (unix_secs + 11_644_473_600) * 10_000_000
}

fn encode_ntlm_str(s: &str, unicode: bool) -> Vec<u8> {
    if unicode {
        utf16le(s)
    } else {
        s.as_bytes().to_vec()
    }
}

fn utf16le(s: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity(s.len() * 2);
    for unit in s.encode_utf16() {
        out.extend_from_slice(&unit.to_le_bytes());
    }
    out
}

fn push_sec_buf(buf: &mut Vec<u8>, len: usize, offset: usize) {
    let len16 = len as u16;
    buf.extend_from_slice(&len16.to_le_bytes());
    buf.extend_from_slice(&len16.to_le_bytes());
    buf.extend_from_slice(&(offset as u32).to_le_bytes());
}

fn read_u16_le(buf: &[u8], offset: usize) -> Result<u16> {
    if offset + 2 > buf.len() {
        bail!("NTLM buffer truncated at offset {offset}");
    }
    Ok(u16::from_le_bytes([buf[offset], buf[offset + 1]]))
}

fn read_u32_le(buf: &[u8], offset: usize) -> Result<u32> {
    if offset + 4 > buf.len() {
        bail!("NTLM buffer truncated at offset {offset}");
    }
    Ok(u32::from_le_bytes([
        buf[offset],
        buf[offset + 1],
        buf[offset + 2],
        buf[offset + 3],
    ]))
}

// ---------------------------------------------------------------------------
// Minimal RFC 1320 MD4, RFC 1321 MD5, and RFC 2104 HMAC-MD5
// ---------------------------------------------------------------------------

fn hmac_md5(key: &[u8], data: &[u8]) -> [u8; 16] {
    let mut block_key = [0u8; 64];
    if key.len() > 64 {
        let hashed = md5(key);
        block_key[..16].copy_from_slice(&hashed);
    } else {
        block_key[..key.len()].copy_from_slice(key);
    }

    let mut ipad = [0x36u8; 64];
    let mut opad = [0x5cu8; 64];
    for i in 0..64 {
        ipad[i] ^= block_key[i];
        opad[i] ^= block_key[i];
    }

    let mut inner = Vec::with_capacity(64 + data.len());
    inner.extend_from_slice(&ipad);
    inner.extend_from_slice(data);
    let inner_hash = md5(&inner);

    let mut outer = [0u8; 64 + 16];
    outer[..64].copy_from_slice(&opad);
    outer[64..].copy_from_slice(&inner_hash);
    md5(&outer)
}

fn md4(input: &[u8]) -> [u8; 16] {
    let mut msg = input.to_vec();
    let bit_len = (input.len() as u64).wrapping_mul(8);
    msg.push(0x80);
    while (msg.len() % 64) != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bit_len.to_le_bytes());

    let mut a0: u32 = 0x6745_2301;
    let mut b0: u32 = 0xefcd_ab89;
    let mut c0: u32 = 0x98ba_dcfe;
    let mut d0: u32 = 0x1032_5476;

    for chunk in msg.chunks_exact(64) {
        let mut x = [0u32; 16];
        for i in 0..16 {
            x[i] = u32::from_le_bytes([
                chunk[4 * i],
                chunk[4 * i + 1],
                chunk[4 * i + 2],
                chunk[4 * i + 3],
            ]);
        }

        let (mut a, mut b, mut c, mut d) = (a0, b0, c0, d0);

        // Round 1
        const R1_S: [u32; 4] = [3, 7, 11, 19];
        for i in 0..16 {
            let f = (b & c) | (!b & d);
            let t = a.wrapping_add(f).wrapping_add(x[i]).rotate_left(R1_S[i % 4]);
            a = d;
            d = c;
            c = b;
            b = t;
        }

        // Round 2
        const R2_IDX: [usize; 16] = [0, 4, 8, 12, 1, 5, 9, 13, 2, 6, 10, 14, 3, 7, 11, 15];
        const R2_S: [u32; 4] = [3, 5, 9, 13];
        for i in 0..16 {
            let g = (b & c) | (b & d) | (c & d);
            let t = a
                .wrapping_add(g)
                .wrapping_add(x[R2_IDX[i]])
                .wrapping_add(0x5a82_7999)
                .rotate_left(R2_S[i % 4]);
            a = d;
            d = c;
            c = b;
            b = t;
        }

        // Round 3
        const R3_IDX: [usize; 16] = [0, 8, 4, 12, 2, 10, 6, 14, 1, 9, 5, 13, 3, 11, 7, 15];
        const R3_S: [u32; 4] = [3, 9, 11, 15];
        for i in 0..16 {
            let h = b ^ c ^ d;
            let t = a
                .wrapping_add(h)
                .wrapping_add(x[R3_IDX[i]])
                .wrapping_add(0x6ed9_eba1)
                .rotate_left(R3_S[i % 4]);
            a = d;
            d = c;
            c = b;
            b = t;
        }

        a0 = a0.wrapping_add(a);
        b0 = b0.wrapping_add(b);
        c0 = c0.wrapping_add(c);
        d0 = d0.wrapping_add(d);
    }

    let mut out = [0u8; 16];
    out[0..4].copy_from_slice(&a0.to_le_bytes());
    out[4..8].copy_from_slice(&b0.to_le_bytes());
    out[8..12].copy_from_slice(&c0.to_le_bytes());
    out[12..16].copy_from_slice(&d0.to_le_bytes());
    out
}

fn md5(input: &[u8]) -> [u8; 16] {
    const S: [u32; 64] = [
        7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20, 5,
        9, 14, 20, 5, 9, 14, 20, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 6, 10,
        15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
    ];
    const K: [u32; 64] = [
        0xd76a_a478, 0xe8c7_b756, 0x2420_70db, 0xc1bd_ceee, 0xf57c_0faf, 0x4787_c62a, 0xa830_4613,
        0xfd46_9501, 0x6980_98d8, 0x8b44_f7af, 0xffff_5bb1, 0x895c_d7be, 0x6b90_1122, 0xfd98_7193,
        0xa679_438e, 0x49b4_0821, 0xf61e_2562, 0xc040_b340, 0x265e_5a51, 0xe9b6_c7aa, 0xd62f_105d,
        0x0244_1453, 0xd8a1_e681, 0xe7d3_fbc8, 0x21e1_cde6, 0xc337_07d6, 0xf4d5_0d87, 0x455a_14ed,
        0xa9e3_e905, 0xfcef_a3f8, 0x676f_02d9, 0x8d2a_4c8a, 0xfffa_3942, 0x8771_f681, 0x6d9d_6122,
        0xfde5_380c, 0xa4be_ea44, 0x4bde_cfa9, 0xf6bb_4b60, 0xbebf_bc70, 0x289b_7ec6, 0xeaa1_27fa,
        0xd4ef_3085, 0x0488_1d05, 0xd9d4_d039, 0xe6db_99e5, 0x1fa2_7cf8, 0xc4ac_5665, 0xf429_2244,
        0x432a_ff97, 0xab94_23a7, 0xfc93_a039, 0x655b_59c3, 0x8f0c_cc92, 0xffef_f47d, 0x8584_5dd1,
        0x6fa8_7e4f, 0xfe2c_e6e0, 0xa301_4314, 0x4e08_11a1, 0xf753_7e82, 0xbd3a_f235, 0x2ad7_d2bb,
        0xeb86_d391,
    ];

    let mut msg = input.to_vec();
    let bit_len = (input.len() as u64).wrapping_mul(8);
    msg.push(0x80);
    while (msg.len() % 64) != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bit_len.to_le_bytes());

    let mut a0: u32 = 0x6745_2301;
    let mut b0: u32 = 0xefcd_ab89;
    let mut c0: u32 = 0x98ba_dcfe;
    let mut d0: u32 = 0x1032_5476;

    for chunk in msg.chunks_exact(64) {
        let mut m = [0u32; 16];
        for i in 0..16 {
            m[i] = u32::from_le_bytes([
                chunk[4 * i],
                chunk[4 * i + 1],
                chunk[4 * i + 2],
                chunk[4 * i + 3],
            ]);
        }

        let (mut a, mut b, mut c, mut d) = (a0, b0, c0, d0);
        for i in 0..64 {
            let (f, g) = match i {
                0..=15 => ((b & c) | (!b & d), i),
                16..=31 => ((d & b) | (!d & c), (5 * i + 1) % 16),
                32..=47 => (b ^ c ^ d, (3 * i + 5) % 16),
                _ => (c ^ (b | !d), (7 * i) % 16),
            };
            let temp = d;
            d = c;
            c = b;
            b = b.wrapping_add(
                a.wrapping_add(f)
                    .wrapping_add(K[i])
                    .wrapping_add(m[g])
                    .rotate_left(S[i]),
            );
            a = temp;
        }

        a0 = a0.wrapping_add(a);
        b0 = b0.wrapping_add(b);
        c0 = c0.wrapping_add(c);
        d0 = d0.wrapping_add(d);
    }

    let mut out = [0u8; 16];
    out[0..4].copy_from_slice(&a0.to_le_bytes());
    out[4..8].copy_from_slice(&b0.to_le_bytes());
    out[8..12].copy_from_slice(&c0.to_le_bytes());
    out[12..16].copy_from_slice(&d0.to_le_bytes());
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn to_hex(bytes: &[u8]) -> String {
        bytes.iter().map(|b| format!("{b:02x}")).collect()
    }

    #[test]
    fn md4_rfc1320_vectors() {
        assert_eq!(to_hex(&md4(b"")), "31d6cfe0d16ae931b73c59d7e0c089c0");
        assert_eq!(to_hex(&md4(b"a")), "bde52cb31de33e46245e05fbdbd6fb24");
        assert_eq!(to_hex(&md4(b"abc")), "a448017aaf21d8525fc10ae87aa6729d");
        assert_eq!(
            to_hex(&md4(b"message digest")),
            "d9130a8164549fe818874806e1c7014b"
        );
    }

    #[test]
    fn md5_rfc1321_vectors() {
        assert_eq!(to_hex(&md5(b"")), "d41d8cd98f00b204e9800998ecf8427e");
        assert_eq!(to_hex(&md5(b"abc")), "900150983cd24fb0d6963f7d28e17f72");
        assert_eq!(
            to_hex(&md5(b"message digest")),
            "f96b697d7cb7938d525a2f31aaf161d0"
        );
    }

    #[test]
    fn hmac_md5_rfc2202_vector() {
        let key = [0x0bu8; 16];
        assert_eq!(
            to_hex(&hmac_md5(&key, b"Hi There")),
            "9294727a3638bb1c13f48ef8158bfc9d"
        );
        assert_eq!(
            to_hex(&hmac_md5(b"Jefe", b"what do ya want for nothing?")),
            "750c783e6ab0b503eaa86e310a5db738"
        );
    }

    #[test]
    fn ntowfv2_ms_nlmp_4_2_4_vector() {
        // MS-NLMP §4.2.4: User="User", UserDom="Domain", Passwd="Password"
        let key = ntowfv2("Password", "User", "Domain");
        assert_eq!(to_hex(&key), "0c868a403bfd7a93a3001ef22ef02e3f");
    }

    #[test]
    fn type3_parses_real_exchange_type2_challenge() {
        // Real Type 2 challenge captured from Exchange Server 2019 (IIS/10.0)
        let type2_b64 = "TlRMTVNTUAACAAAADgAOADgAAAAFgomiaNtByUwPY6kAAAAAAAAAAJoAmgBGAAAACgB8TwAAAA9FAFAAQQBZAFUATgBJAAIADgBFAFAAQQBZAFUATgBJAAEAEgBFAFgAQwBIAEEATgBHAEUAMQAEABYAZQBwAGEAeQB1AG4AaQAuAGMAbwBtAAMAKgBFAHgAYwBoAGEAbgBnAGUAMQAuAGUAcABhAHkAdQBuAGkALgBjAG8AbQAFABYAZQBwAGEAeQB1AG4AaQAuAGMAbwBtAAcACAArz9hc1ZLdAQAAAAA=";
        let type3_b64 =
            build_type3_message_b64(type2_b64, r"EPAYUNI\testuser", "secret").expect("type3");
        let bytes = STANDARD.decode(type3_b64).expect("valid base64");
        assert_eq!(&bytes[0..8], b"NTLMSSP\0");
        assert_eq!(u32::from_le_bytes([bytes[8], bytes[9], bytes[10], bytes[11]]), 3);
        // LM response should be 24 zero bytes since MsvAvTimestamp was present
        let lm_len = u16::from_le_bytes([bytes[12], bytes[13]]) as usize;
        let lm_off = u32::from_le_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]) as usize;
        assert_eq!(lm_len, 24);
        assert_eq!(&bytes[lm_off..lm_off + lm_len], &[0u8; 24]);
    }

    #[test]
    fn split_domain_user_formats() {
        assert_eq!(split_domain_user(r"EPAYUNI\alice"), ("EPAYUNI", "alice"));
        assert_eq!(
            split_domain_user("alice@epayuni.com"),
            ("", "alice@epayuni.com")
        );
        assert_eq!(split_domain_user("alice"), ("", "alice"));
    }
}
