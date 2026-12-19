import { profilePayload } from '../src/main/plugins/profilePayload'

// Export only the profile evidence. Review and signing happen outside Orbit.
process.stdout.write(profilePayload)
