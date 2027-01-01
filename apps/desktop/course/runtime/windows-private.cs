using System;
using System.IO;
using System.Security.AccessControl;
using System.Security.Principal;

// This helper handles file metadata only. No document content crosses the process boundary.
internal static class WindowsPrivateFiles {
    private static readonly SecurityIdentifier User = WindowsIdentity.GetCurrent().User;
    private static readonly SecurityIdentifier Admins =
        new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid, null);
    private static readonly SecurityIdentifier SystemAccount =
        new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null);

    private static void PrivateRules(FileSystemSecurity acl, bool folder) {
        acl.SetOwner(User);
        acl.SetAccessRuleProtection(true, false);
        acl.AddAccessRule(new FileSystemAccessRule(User, FileSystemRights.FullControl,
            folder ? InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit
                   : InheritanceFlags.None,
            PropagationFlags.None, AccessControlType.Allow));
    }

    private static bool Check(string path, bool folder) {
        FileAttributes attrs = File.GetAttributes(path);
        if ((attrs & FileAttributes.ReparsePoint) != 0 || ((attrs & FileAttributes.Directory) != 0) != folder)
            return false;
        FileSystemSecurity acl = folder
            ? (FileSystemSecurity)Directory.GetAccessControl(path)
            : File.GetAccessControl(path);
        // Elevated Windows sessions may assign the local Administrators group
        // as owner even when a legacy file grants access only to this user.
        var owner = acl.GetOwner(typeof(SecurityIdentifier));
        if (!User.Equals(owner) && !Admins.Equals(owner)) return false;
        bool userAccess = false;
        foreach (FileSystemAccessRule r in acl.GetAccessRules(true, true, typeof(SecurityIdentifier))) {
            if (r.AccessControlType != AccessControlType.Allow ||
                (r.PropagationFlags & PropagationFlags.InheritOnly) != 0)
                continue;
            if (User.Equals(r.IdentityReference)) userAccess = true;
            else if (!SystemAccount.Equals(r.IdentityReference) && !Admins.Equals(r.IdentityReference))
                return false;
        }
        return userAccess;
    }

    public static int Main(string[] args) {
        try {
            if (args.Length != 2) return 2;
            string path = Path.GetFullPath(args[1]);
            switch (args[0]) {
                case "directory":
                    var security = new DirectorySecurity();
                    PrivateRules(security, true);
                    Directory.CreateDirectory(path, security);
                    return Check(path, true) ? 0 : 1;
                case "create":
                    var acl = new FileSecurity();
                    PrivateRules(acl, false);
                    using (new FileStream(path, FileMode.CreateNew, FileSystemRights.FullControl,
                        FileShare.None, 4096, FileOptions.None, acl)) {}
                    return Check(path, false) ? 0 : 1;
                case "verify":
                    return Check(path, false) ? 0 : 1;
                default:
                    return 2;
            }
        } catch (Exception) {
            return 1;
        }
    }
}
