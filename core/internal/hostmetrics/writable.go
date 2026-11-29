package hostmetrics

import (
	"context"
	"fmt"
	pathpkg "path"
	"strings"
	"time"

	"github.com/HazelnutParadise/hazelminx/core/internal/jobs"
	"github.com/HazelnutParadise/hazelminx/core/internal/protocol"
)

// WritePrecheckMaxAge is how old a host's latest sample may be and still
// stop a job. An older one says nothing about the host now, so the job goes
// on and the host itself answers.
const WritePrecheckMaxAge = 5 * time.Minute

// filesystemOf returns the file system of s that holds path: the one with
// the longest mount point at or above it.
func filesystemOf(s *protocol.MetricsSample, path string) *protocol.Filesystem {
	// Cleaned first, so "/mnt/a/../b" is judged as "/mnt/b".
	path = pathpkg.Clean("/" + path)
	var best *protocol.Filesystem
	for i := range s.Filesystems {
		mp := "/" + strings.Trim(s.Filesystems[i].MountPoint, "/")
		if mp != "/" && path != mp && !strings.HasPrefix(path, mp+"/") {
			continue
		}
		if best == nil || len(mp) > len("/"+strings.Trim(best.MountPoint, "/")) {
			best = &s.Filesystems[i]
		}
	}
	return best
}

// WriteRefusal says why a job cannot write somewhere on a host.
type WriteRefusal struct {
	MountPoint string
	// Reason is "read-only" or "inodes-exhausted".
	Reason string
}

// CheckWrite reports why access ("create" or "write", see jobs.ResourceRef)
// at path cannot work on the host that sent s, or nil. A read-only file
// system refuses both; one with no free inodes refuses "create" only:
// existing files can still be changed or removed there.
func CheckWrite(s *protocol.MetricsSample, path, access string) *WriteRefusal {
	if access != jobs.AccessCreate && access != jobs.AccessWrite {
		return nil
	}
	fs := filesystemOf(s, path)
	if fs == nil {
		return nil
	}
	if fs.ReadOnly {
		return &WriteRefusal{MountPoint: fs.MountPoint, Reason: "read-only"}
	}
	if access == jobs.AccessCreate && fs.Inodes == protocol.InodesOK && fs.InodesFree != nil && fs.InodesTotal != nil && *fs.InodesTotal > 0 && *fs.InodesFree == 0 {
		return &WriteRefusal{MountPoint: fs.MountPoint, Reason: "inodes-exhausted"}
	}
	return nil
}

// JobPrecheck is the jobs.Options.Precheck that stops a job before it runs
// when a mount or path it declared with an Access is on a file system the
// host's latest sample shows as read-only or, for "create", out of inodes
// (T-165). A host without a recent sample is not judged.
func (s *Store) JobPrecheck(ctx context.Context, j *jobs.Job) *jobs.StepError {
	samples := map[string]*Latest{}
	for _, r := range j.Resources {
		if r.Access == "" || (r.Kind != "path" && r.Kind != "mount") {
			continue
		}
		node := r.Node
		if node == "" {
			node = j.Node
		}
		path := r.ResolvedPath
		if path == "" {
			path = r.Path
		}
		if path == "" {
			path = r.Mount
		}
		if node == "" || path == "" {
			continue
		}
		l, seen := samples[node]
		if !seen {
			// Jobs name a node by its fingerprint; samples are kept by node id.
			var id string
			if err := s.db.QueryRowContext(ctx, `SELECT id FROM nodes WHERE fingerprint = ? OR id = ? ORDER BY fingerprint = ? DESC LIMIT 1`, node, node, node).Scan(&id); err == nil {
				got, err := s.Latest(ctx, id)
				if err == nil && got != nil && s.now().Sub(got.ReceivedAt) <= WritePrecheckMaxAge {
					l = got
				}
			}
			samples[node] = l
		}
		if l == nil {
			continue
		}
		ref := CheckWrite(&l.Sample, path, r.Access)
		if ref == nil {
			continue
		}
		se := &jobs.StepError{Code: "PRECHECK_FAILED", Evidence: []string{"host-metrics://" + node + "/filesystems"}}
		switch ref.Reason {
		case "read-only":
			se.Summary = fmt.Sprintf("the file system at %s on this host is mounted read-only, so nothing can be written under %s", ref.MountPoint, path)
			se.SuggestedActions = []string{"inspect-node", "choose-another-destination"}
		default:
			se.Summary = fmt.Sprintf("the file system at %s on this host has no free inodes: it may still have space, but no new file can be created under %s", ref.MountPoint, path)
			se.SuggestedActions = []string{"free-space", "choose-another-destination"}
		}
		return se
	}
	return nil
}
