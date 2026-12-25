package mail

// Modes say how email goes out, for the admin page: through an SMTP
// server, into files (tests), or into the server's log.
const (
	ModeSMTP = "smtp"
	ModeFile = "file"
	ModeLog  = "log"
)

// Sends reports whether what a sender is given reaches anyone: into the log it does not.
func Sends(s Sender) bool {
	_, isLog := s.(logSender)
	return !isLog
}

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
