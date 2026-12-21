# Authenticate before you add volume

channel: mastodon
kind: value

Authenticate before adding email volume. Unverified domains mean more spam folders. Start with SPF, DKIM, DMARC, then consider a separate sending domain. Verify records after tool changes to prevent pipeline leaks.
