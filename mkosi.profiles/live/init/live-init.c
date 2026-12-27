// The first program of the live ISO (rdinit=/live/init on the kernel
// command line), before systemd.
//
// The live system travels in the initrd of its Unified Kernel Image. Its /usr
// is not unpacked file by file into memory (that took about 5 GB of RAM):
// it is one compressed erofs image, /live/usr.erofs, which stays compressed
// in memory and is mounted read-only on /usr, as on an installed XeeonOS.
// This program loads the erofs driver (/live/modules/, in the order listed in
// /live/modules/order), mounts the image and starts systemd.
//
// It is linked statically: until /usr is mounted there are no libraries.
// Built by mkosi.profiles/live/mkosi.build.chroot; the image and the modules
// are made by mkosi.conf.d/live/mkosi.finalize.
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <sys/mount.h>
#include <sys/syscall.h>
#include <unistd.h>

#ifndef MODULE_INIT_COMPRESSED_FILE
#define MODULE_INIT_COMPRESSED_FILE 4
#endif

static void say(const char *what, const char *name) {
    // The kernel's console: no /dev/console file yet is needed, the kernel
    // opened it for us (fd 0, 1, 2) when it exists.
    dprintf(2, "xeeonos-live-init: %s %s: %m\n", what, name);
}

static void load_modules(void) {
    FILE *order = fopen("/live/modules/order", "r");
    if (!order) {
        say("cannot read", "/live/modules/order");
        return;
    }
    char line[256];
    while (fgets(line, sizeof line, order)) {
        line[strcspn(line, "\n")] = 0;
        if (!line[0])
            continue;
        char path[512];
        snprintf(path, sizeof path, "/live/modules/%s", line);
        int fd = open(path, O_RDONLY | O_CLOEXEC);
        if (fd < 0) {
            say("cannot open", path);
            continue;
        }
        int flags = strstr(line, ".ko.") ? MODULE_INIT_COMPRESSED_FILE : 0;
        // Built into the kernel or already loaded: EEXIST, fine.
        if (syscall(SYS_finit_module, fd, "", flags) != 0 && errno != EEXIST)
            say("cannot load", path);
        close(fd);
    }
    fclose(order);
}

int main(int argc, char **argv) {
    (void)argc;
    load_modules();
    // erofs reads the image file directly (no loop device needed).
    if (mount("/live/usr.erofs", "/usr", "erofs", MS_RDONLY | MS_NODEV, NULL) != 0)
        say("cannot mount", "/live/usr.erofs on /usr");
    argv[0] = "/usr/lib/systemd/systemd";
    execv(argv[0], argv);
    say("cannot start", argv[0]);
    // Nothing else to do: wait, so that the message stays on the screen
    // (exiting would make the kernel panic at once).
    for (;;)
        pause();
}
