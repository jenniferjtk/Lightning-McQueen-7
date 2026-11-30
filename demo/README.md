# Demo files

Sample files for demoing bulk loading. They use made-up people at
`example.com`, and every account they create has the password
`DemoPass123`, so use them only for demos and change those passwords
afterward.

- `admin-bulk-import.txt`: for **Admin → Users → "Bulk import
  organizations and users"**. One pipe-delimited record per line:
  - `O|organization` creates a sponsor organization.
  - `S|organization|first|last|email|||password` creates a sponsor user in it.
  - `D|organization|first|last|email|points|reason|password` creates a
    driver in it, optionally starting with points (with a reason).
- `sponsor-bulk-users.csv`: for **Sponsor → Driver Management → "Add users
  from a file"**. A CSV with the header
  `email,first_name,last_name,role,password`; the new users join the
  uploading sponsor's organization.

Import each file only once. A second import reports the organization or the
email addresses as already existing, and the admin file would award the
drivers' starting points again.
