export class ImapFlow { constructor() {} async connect() { const e = new Error('Mailboxes can’t be connected from the online demo. In your own installation this reads the mailbox over IMAP.'); e.code = 'DEMO'; throw e; } }
export default { ImapFlow };
