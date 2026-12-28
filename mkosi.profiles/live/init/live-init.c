// The first program of the live ISO (rdinit=/live/init on the kernel
// command line), before systemd.
//
// The live system's /usr is not in the Unified Kernel Image: carried in its
// initrd, the system had to be held in memory whole (about 5 GB of RAM), and
// the firmware could not even load a UKI that large on computers with 4 GB.
// /usr is one erofs image on the ISO, live/usr.erofs, with a dm-verity hash
// tree after it; its root hash is in the UKI (/live/usr.roothash), which
// Secure Boot checks, so the image is checked too, block by block as it is
// read. This program:
//   1. loads the drivers of the places an ISO can be on (/live/modules, in
//      the order of /live/modules/order): DVD, USB stick, SD card, NVMe,
//      the file systems of sticks, loop, dm-verity, erofs;
//   2. finds the medium: a device whose ISO 9660 volume is labeled XEEONOS
//      (the ISO written onto a stick, or a DVD), or else an XEEONOS ISO
//      file on a stick (Ventoy and the like), up to 3 folders down, the
//      newest name first (as xctl's install/medium.rs does); only the ISO of
//      this very build counts (its live/usr.verity is the same as ours);
//   3. mounts it on /live/medium (read-only), opens live/usr.erofs through
//      a loop device and dm-verity, mounts it on /usr, and starts systemd.
//
// It is linked statically: until /usr is mounted there are no libraries.
// Built by mkosi.profiles/live/mkosi.build.chroot; the image, the hash and
// the modules are made by mkosi.conf.d/live/mkosi.finalize.
#define _GNU_SOURCE
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <linux/dm-ioctl.h>
#include <linux/loop.h>
#include <stdarg.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/mount.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <sys/sysmacros.h>
#include <time.h>
#include <unistd.h>

#ifndef MODULE_INIT_COMPRESSED_FILE
#define MODULE_INIT_COMPRESSED_FILE 4
#endif

#define LABEL "XEEONOS"
#define MEDIUM "/live/medium"
#define HOST "/live/host"
#define IMAGE MEDIUM "/live/usr.erofs"
// How long to wait for the medium (slow USB sticks and DVDs), in seconds,
// before saying so on the screen (then it goes on looking).
#define WAIT 20
// How many folders down an ISO file is looked for on a stick (Ventoy starts
// one from any folder; the limit only stops a folder loop on ext4 or btrfs).
#define ISO_DEPTH 16

static void say(const char *fmt, ...) {
    char text[512];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(text, sizeof text, fmt, ap);
    va_end(ap);
    // The kernel's log reaches every console (the screen and the serial
    // port) without opening any of them.
    int fd = open("/dev/kmsg", O_WRONLY | O_CLOEXEC);
    if (fd >= 0) {
        dprintf(fd, "<3>xeeonos-live: %s\n", text);
        close(fd);
    }
    dprintf(2, "xeeonos-live: %s\n", text);
}

static void load_modules(void) {
    FILE *order = fopen("/live/modules/order", "r");
    if (!order) {
        say("cannot read /live/modules/order: %m");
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
            say("cannot open %s: %m", path);
            continue;
        }
        int flags = strstr(line, ".ko.") ? MODULE_INIT_COMPRESSED_FILE : 0;
        if (syscall(SYS_finit_module, fd, "", flags) != 0 && errno != EEXIST)
            say("cannot load %s: %m", path);
        close(fd);
    }
    fclose(order);
}

// The volume label of the ISO 9660 file system in `path` (a device or a
// file): the primary volume descriptor is the 17th 2 KiB sector, "CD001" at
// byte 1, the label at bytes 40-71.
static int iso_label_is(const char *path, const char *label) {
    int fd = open(path, O_RDONLY | O_CLOEXEC);
    if (fd < 0)
        return 0;
    unsigned char pvd[72];
    ssize_t n = pread(fd, pvd, sizeof pvd, 16 * 2048);
    close(fd);
    if (n != (ssize_t)sizeof pvd || pvd[0] != 1 || memcmp(pvd + 1, "CD001", 5) != 0)
        return 0;
    char found[33];
    memcpy(found, pvd + 40, 32);
    found[32] = 0;
    for (int i = 31; i >= 0 && found[i] == ' '; i--)
        found[i] = 0;
    return strcmp(found, label) == 0;
}

// A loop device, read-only, for `file`. Returns its path in `dev`.
static int loop_open(const char *file, char *dev, size_t size) {
    int ctl = open("/dev/loop-control", O_RDWR | O_CLOEXEC);
    if (ctl < 0)
        return -1;
    int n = ioctl(ctl, LOOP_CTL_GET_FREE);
    close(ctl);
    if (n < 0)
        return -1;
    snprintf(dev, size, "/dev/loop%d", n);
    int back = open(file, O_RDONLY | O_CLOEXEC);
    if (back < 0)
        return -1;
    int loop = -1;
    for (int i = 0; i < 50 && loop < 0; i++) {
        loop = open(dev, O_RDONLY | O_CLOEXEC);
        if (loop < 0)
            usleep(20000);
    }
    if (loop < 0) {
        close(back);
        return -1;
    }
    struct loop_config config = {0};
    config.fd = (uint32_t)back;
    config.block_size = 4096;
    // No LO_FLAGS_AUTOCLEAR: it would free the device at the close() below,
    // before dm-verity or mount opens it.
    config.info.lo_flags = LO_FLAGS_READ_ONLY;
    // 512-byte sectors: without a size, newer kernels take the page size of
    // the file system below, and ISO 9660 (2 KiB blocks) cannot be mounted.
    config.block_size = 512;
    int r = ioctl(loop, LOOP_CONFIGURE, &config);
    if (r != 0) {
        // A block size the file system below does not take: the default.
        config.block_size = 0;
        r = ioctl(loop, LOOP_CONFIGURE, &config);
    }
    close(back);
    close(loop);
    return r;
}

static char *read_line(const char *path);

// Whether the medium mounted on MEDIUM is the one this UKI was made with:
// its live/usr.verity is the same as ours (another version's ISO, also
// labeled XEEONOS, can be on the same Ventoy stick).
static int medium_matches(void) {
    char ours[512];
    char *line = read_line("/live/usr.verity");
    if (!line)
        return 0;
    snprintf(ours, sizeof ours, "%s", line);
    line = read_line(MEDIUM "/live/usr.verity");
    return line && strcmp(line, ours) == 0;
}

// Free a loop device that is not used after all.
static void loop_close(const char *dev) {
    int fd = open(dev, O_RDONLY | O_CLOEXEC);
    if (fd >= 0) {
        ioctl(fd, LOOP_CLR_FD, 0);
        close(fd);
    }
}

// Where the medium is, for xctl (install/medium.rs reads /live/medium-info,
// in the format of its cache): "device <dev>", or "iso <partition> <disk>
// <file in the partition>". A loop device now carries the label XEEONOS
// for an ISO file: without this, the stick holding it would be offered as
// a disk to install on.
static void tell_xctl(const char *line) {
    FILE *f = fopen("/live/medium-info", "w");
    if (f) {
        fprintf(f, "%s\n", line);
        fclose(f);
    }
}

// The disk a partition is on ("/dev/sda" for "sda1"), or the device itself.
static void parent_disk(const char *name, char *disk, size_t size) {
    char link[512], real[4096];
    snprintf(link, sizeof link, "/sys/class/block/%s/partition", name);
    snprintf(disk, size, "/dev/%s", name);
    if (access(link, F_OK) != 0)
        return;
    snprintf(link, sizeof link, "/sys/class/block/%s", name);
    if (!realpath(link, real))
        return;
    char *slash = strrchr(real, '/');
    if (!slash)
        return;
    *slash = 0;
    slash = strrchr(real, '/');
    if (slash)
        snprintf(disk, size, "/dev/%s", slash + 1);
}

// Mount `dev` read-only on `dir` with the first file system type that works.
static int mount_ro(const char *dev, const char *dir, const char *const *types) {
    for (; *types; types++)
        if (mount(dev, dir, *types, MS_RDONLY | MS_NODEV | MS_NOSUID, NULL) == 0)
            return 0;
    return -1;
}

static const char *const ISO_TYPES[] = {"iso9660", NULL};
static const char *const STICK_TYPES[] = {"exfat", "vfat", "ntfs3", "ext4", "btrfs", NULL};

static int by_name_newest_first(const struct dirent **a, const struct dirent **b) {
    return strcmp((*b)->d_name, (*a)->d_name);
}

// An XEEONOS ISO file of this version in `dir` and its folders (`depth`
// levels down), newest name first: mounted on MEDIUM through a loop device.
static int find_iso(const char *dir, int depth, const char *dev) {
    struct dirent **list;
    int n = scandir(dir, &list, NULL, by_name_newest_first);
    if (n < 0)
        return 0;
    int ok = 0;
    for (int pass = 0; pass < 2 && !ok; pass++) {
        for (int i = 0; i < n && !ok; i++) {
            const char *name = list[i]->d_name;
            if (name[0] == '.')
                continue;
            char path[4096];
            snprintf(path, sizeof path, "%s/%s", dir, name);
            struct stat st;
            if (stat(path, &st) != 0)
                continue;
            size_t len = strlen(name);
            if (pass == 0 && S_ISREG(st.st_mode) && len > 4 &&
                strcasecmp(name + len - 4, ".iso") == 0 && iso_label_is(path, LABEL)) {
                char loopdev[64];
                if (loop_open(path, loopdev, sizeof loopdev) != 0) {
                    say("cannot open %s: %m", path);
                } else if (mount_ro(loopdev, MEDIUM, ISO_TYPES) != 0) {
                    say("cannot mount %s: %m", path);
                    loop_close(loopdev);
                } else if (medium_matches()) {
                    say("medium: %s on %s", path + strlen(HOST), dev);
                    char disk[300], line[8192];
                    parent_disk(dev + strlen("/dev/"), disk, sizeof disk);
                    snprintf(line, sizeof line, "iso %s %s %s", dev, disk,
                             path + strlen(HOST "/"));
                    tell_xctl(line);
                    ok = 1;
                } else {
                    say("%s is another version of XeeonOS", path + strlen(HOST));
                    umount(MEDIUM);
                    loop_close(loopdev);
                }
            } else if (pass == 1 && S_ISDIR(st.st_mode) && depth > 0) {
                ok = find_iso(path, depth - 1, dev);
            }
        }
    }
    for (int i = 0; i < n; i++)
        free(list[i]);
    free(list);
    return ok;
}

// Look once at every block device. 1: the medium is mounted on MEDIUM.
static int look(int ventoy) {
    DIR *d = opendir("/sys/class/block");
    if (!d)
        return 0;
    struct dirent *e;
    int ok = 0;
    while (!ok && (e = readdir(d))) {
        const char *name = e->d_name;
        if (name[0] == '.' || !strncmp(name, "loop", 4) || !strncmp(name, "ram", 3) ||
            !strncmp(name, "zram", 4) || !strncmp(name, "dm-", 3))
            continue;
        char dev[300];
        snprintf(dev, sizeof dev, "/dev/%s", name);
        if (!ventoy) {
            // The ISO itself: a DVD, a stick it was written onto, or the
            // partition that maps its file system.
            if (iso_label_is(dev, LABEL) && mount_ro(dev, MEDIUM, ISO_TYPES) == 0) {
                if (medium_matches()) {
                    say("medium: %s", dev);
                    char line[400];
                    snprintf(line, sizeof line, "device %s", dev);
                    tell_xctl(line);
                    ok = 1;
                } else {
                    umount(MEDIUM);
                }
            }
            continue;
        }
        // An ISO file on a stick.
        if (mount_ro(dev, HOST, STICK_TYPES) != 0)
            continue;
        ok = find_iso(HOST, ISO_DEPTH, dev);
        if (!ok)
            umount(HOST);
    }
    closedir(d);
    return ok;
}

static int find_medium(void) {
    struct timespec start;
    clock_gettime(CLOCK_MONOTONIC, &start);
    int told = 0;
    for (;;) {
        if (look(0) || look(1))
            return 0;
        struct timespec now;
        clock_gettime(CLOCK_MONOTONIC, &now);
        if (!told && now.tv_sec - start.tv_sec >= WAIT) {
            say("looking for the XeeonOS USB stick or DVD (labeled " LABEL
                "): if it was taken out, put it back in");
            told = 1;
        }
        usleep(250000);
    }
}

static char *read_line(const char *path) {
    static char line[512];
    FILE *f = fopen(path, "r");
    if (!f)
        return NULL;
    char *r = fgets(line, sizeof line, f);
    fclose(f);
    if (!r)
        return NULL;
    line[strcspn(line, "\n")] = 0;
    return line;
}

// dm-verity over the image (data, then its hash tree, in the same file):
// /dev/mapper/... is not there yet, so the device is used by its number.
static int verity(const char *loopdev, char *dev, size_t size) {
    // /live/usr.verity: "<data blocks> <hash start block> <root hash> <salt>".
    char *params = read_line("/live/usr.verity");
    if (!params)
        return -1;
    unsigned long long blocks, hash_start;
    char hash[129], salt[129];
    if (sscanf(params, "%llu %llu %128s %128s", &blocks, &hash_start, hash, salt) != 4)
        return -1;

    int ctl = open("/dev/mapper/control", O_RDWR | O_CLOEXEC);
    if (ctl < 0) {
        mkdir("/dev/mapper", 0755);
        mknod("/dev/mapper/control", S_IFCHR | 0600, makedev(10, 236));
        ctl = open("/dev/mapper/control", O_RDWR | O_CLOEXEC);
    }
    if (ctl < 0)
        return -1;

    char buf[16384];
    struct dm_ioctl *io = (struct dm_ioctl *)buf;
    // Create.
    memset(buf, 0, sizeof buf);
    io->version[0] = DM_VERSION_MAJOR;
    io->data_size = sizeof buf;
    io->data_start = sizeof *io;
    snprintf(io->name, sizeof io->name, "xeeonos-live-usr");
    if (ioctl(ctl, DM_DEV_CREATE, io) != 0)
        goto fail;
    dev_t number = (dev_t)io->dev;
    // Load the table: one verity target over the whole data.
    memset(buf, 0, sizeof buf);
    io->version[0] = DM_VERSION_MAJOR;
    io->data_size = sizeof buf;
    io->data_start = sizeof *io;
    io->target_count = 1;
    io->flags = DM_READONLY_FLAG;
    snprintf(io->name, sizeof io->name, "xeeonos-live-usr");
    struct dm_target_spec *t = (struct dm_target_spec *)(buf + sizeof *io);
    t->sector_start = 0;
    t->length = blocks * 8; // 4 KiB blocks, 512-byte sectors
    snprintf(t->target_type, sizeof t->target_type, "verity");
    char *table = (char *)(t + 1);
    snprintf(table, sizeof buf - sizeof *io - sizeof *t,
             "1 %s %s 4096 4096 %llu %llu sha256 %s %s", loopdev, loopdev, blocks, hash_start,
             hash, salt);
    t->next = 0;
    if (ioctl(ctl, DM_TABLE_LOAD, io) != 0)
        goto fail;
    // Resume: the device works.
    memset(buf, 0, sizeof buf);
    io->version[0] = DM_VERSION_MAJOR;
    io->data_size = sizeof buf;
    io->data_start = sizeof *io;
    snprintf(io->name, sizeof io->name, "xeeonos-live-usr");
    if (ioctl(ctl, DM_DEV_SUSPEND, io) != 0)
        goto fail;
    close(ctl);
    snprintf(dev, size, "/live/usr-device");
    unlink(dev);
    return mknod(dev, S_IFBLK | 0400, number);
fail:
    say("dm-verity: %m (%llu data blocks, hash from block %llu, on %s)", blocks, hash_start,
        loopdev);
    close(ctl);
    return -1;
}

int main(int argc, char **argv) {
    (void)argc;
    mkdir("/dev", 0755);
    mkdir("/sys", 0755);
    mount("devtmpfs", "/dev", "devtmpfs", MS_NOSUID, "mode=0755");
    mount("sysfs", "/sys", "sysfs", MS_NOSUID | MS_NODEV | MS_NOEXEC, NULL);
    mkdir(MEDIUM, 0755);
    mkdir(HOST, 0755);
    load_modules();

    find_medium();
    char loopdev[64], usr[64];
    if (loop_open(IMAGE, loopdev, sizeof loopdev) != 0)
        say("cannot open " IMAGE ": %m");
    else if (verity(loopdev, usr, sizeof usr) != 0)
        say("cannot check " IMAGE " (dm-verity)");
    else if (mount(usr, "/usr", "erofs", MS_RDONLY | MS_NODEV, NULL) != 0)
        say("cannot mount " IMAGE " on /usr: %m");
    else {
        argv[0] = "/usr/lib/systemd/systemd";
        execv(argv[0], argv);
        say("cannot start systemd: %m");
    }
    say("XeeonOS cannot start from this USB stick or DVD: it may be damaged "
        "(write the ISO again)");
    // Exiting would make the kernel panic at once: wait, the message stays.
    for (;;)
        pause();
}
