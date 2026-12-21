"""Run the bundled sync worker without requiring a system Python."""
import sys

import siki_periodic
import siki_profile_sync


if __name__ == "__main__":
    commands = {"profile": siki_profile_sync.main, "periodic": siki_periodic.main,
                "phone-posts": siki_profile_sync.main_phone_posts}
    if len(sys.argv) < 3 or sys.argv[1] != "--worker" or sys.argv[2] not in commands:
        raise SystemExit("Expected --worker profile, periodic or phone-posts")
    main = commands[sys.argv[2]]
    del sys.argv[1:3]
    raise SystemExit(main())
