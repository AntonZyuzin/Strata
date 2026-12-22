//! Where a server may be, by what a person typed or pasted.

use url::Url;

/// The addresses to ask, the one to prefer first, and what stood after the
/// address: a link of a board names its server too.
#[derive(Debug, PartialEq, Eq)]
pub struct Asked {
    pub origins: Vec<String>,
    pub rest: String,
}

/// `192.168.1.5:8080`, `gexogon.example.com`, `http://…`, a link of a board.
/// With no scheme both ways are asked, the encrypted one is taken when it
/// answers. None — no address in it, or one with a password inside.
pub fn read(typed: &str) -> Option<Asked> {
    let typed = typed.trim();
    let (schemes, bare): (&[&str], &str) = match typed.split_once("://") {
        Some((s, bare)) if s.eq_ignore_ascii_case("https") => (&["https"], bare),
        Some((s, bare)) if s.eq_ignore_ascii_case("http") => (&["http"], bare),
        Some(_) => return None,
        None => (&["https", "http"], typed),
    };
    if bare.is_empty() || bare.contains(char::is_whitespace) {
        return None;
    }
    let mut asked = Asked {
        origins: Vec::new(),
        rest: String::new(),
    };
    for scheme in schemes {
        let url = Url::parse(&format!("{scheme}://{bare}")).ok()?;
        if !url.username().is_empty() || url.password().is_some() || !url.has_host() {
            return None;
        }
        asked.origins.push(url.origin().ascii_serialization());
        asked.rest = url.path().to_owned();
        if let Some(f) = url.fragment() {
            asked.rest.push('#');
            asked.rest.push_str(f);
        }
    }
    Some(asked)
}

/// The host of an address: a server's name while it has told none.
pub fn host(origin: &str) -> &str {
    origin.split_once("://").map_or(origin, |(_, h)| h)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn of(typed: &str) -> Option<(Vec<String>, String)> {
        read(typed).map(|a| (a.origins, a.rest))
    }

    fn some(origins: &[&str], rest: &str) -> Option<(Vec<String>, String)> {
        Some((origins.iter().map(|&o| o.into()).collect(), rest.into()))
    }

    #[test]
    fn a_bare_address_is_asked_both_ways_the_encrypted_first() {
        assert_eq!(
            of(" 192.168.1.5:8080 "),
            some(
                &["https://192.168.1.5:8080", "http://192.168.1.5:8080"],
                "/"
            )
        );
        assert_eq!(
            of("Gexogon.Example.com"),
            some(
                &["https://gexogon.example.com", "http://gexogon.example.com"],
                "/"
            )
        );
        assert_eq!(
            of("[::1]:8080"),
            some(&["https://[::1]:8080", "http://[::1]:8080"], "/")
        );
        // Not a scheme: a name of this network with a port.
        assert_eq!(
            of("nas:8080"),
            some(&["https://nas:8080", "http://nas:8080"], "/")
        );
    }

    #[test]
    fn a_scheme_said_is_kept() {
        assert_eq!(of("http://nas:80/"), some(&["http://nas"], "/"));
        assert_eq!(of("HTTPS://nas"), some(&["https://nas"], "/"));
    }

    #[test]
    fn a_link_of_a_board_names_its_server_and_what_to_open() {
        assert_eq!(
            of("http://10.0.0.2:8080/b/AbC-1#c-01X"),
            some(&["http://10.0.0.2:8080"], "/b/AbC-1#c-01X")
        );
        assert_eq!(
            of("10.0.0.2/w/01A/n/01B").map(|(_, rest)| rest).as_deref(),
            Some("/w/01A/n/01B")
        );
    }

    #[test]
    fn what_is_no_address_is_not_one() {
        for typed in [
            "",
            "   ",
            "http://",
            "my server",
            "ftp://nas",
            "file:///etc/passwd",
            "anna:secret@nas",
            "nas:99999",
        ] {
            assert_eq!(of(typed), None, "{typed}");
        }
    }

    #[test]
    fn a_host_names_a_server_with_no_name() {
        assert_eq!(host("http://10.0.0.2:8080"), "10.0.0.2:8080");
    }
}
