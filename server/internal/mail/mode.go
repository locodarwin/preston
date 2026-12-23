package mail

// Modes say how email goes out, for the admin page: through an SMTP
// server, into files (tests), or into the server's log.
const (
	ModeSMTP = "smtp"
	ModeFile = "file"
	ModeLog  = "log"
)

// ModeOf says how a sender sends.
func ModeOf(s Sender) string {
	switch s.(type) {
	case fileSender:
		return ModeFile
	case *smtpSender:
		return ModeSMTP
	}
	return ModeLog
}
