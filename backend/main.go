package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"
)

func zoridEnv(key string) string {
	if value := os.Getenv("ZORID_" + key); value != "" {
		return value
	}
	return os.Getenv("KLAC_" + key)
}

func main() {
	if err := run(os.Args[1:]); err != nil {
		log.Fatal(err)
	}
}

func run(args []string) error {
	if len(args) == 0 {
		return fmt.Errorf("usage: zoridd {migrate|provision|serve|search-worker|search-rebuild}")
	}
	dsn := zoridEnv("DATABASE_URL")
	if dsn == "" {
		return fmt.Errorf("ZORID_DATABASE_URL is required")
	}
	db, err := sql.Open("postgres", dsn)
	if err != nil {
		return err
	}
	defer db.Close()
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	switch args[0] {
	case "migrate":
		return migrate(ctx, db)
	case "provision":
		cmd := flag.NewFlagSet("provision", flag.ContinueOnError)
		workspace := cmd.String("workspace", "", "workspace ID")
		actor := cmd.String("actor", "", "actor ID")
		kind := cmd.String("kind", "", "user or agent")
		role := cmd.String("role", "", "reader or writer")
		if err := cmd.Parse(args[1:]); err != nil {
			return err
		}
		c, err := provision(ctx, db, *workspace, *actor, *kind, *role)
		if err != nil {
			return err
		}
		return json.NewEncoder(os.Stdout).Encode(c)
	case "search-rebuild":
		cmd := flag.NewFlagSet("search-rebuild", flag.ContinueOnError)
		workspace := cmd.String("workspace", "", "rebuild only this workspace")
		if err := cmd.Parse(args[1:]); err != nil {
			return err
		}
		return rebuildSearchIndex(ctx, db, *workspace)
	case "search-worker":
		files, err := fileStorageFromEnv()
		if err != nil {
			return err
		}
		if err := db.PingContext(ctx); err != nil {
			return err
		}
		configuredSearchIndexer(db, files).run(ctx)
		return nil
	case "serve":
		if err := db.PingContext(ctx); err != nil {
			return err
		}
		files, err := fileStorageFromEnv()
		if err != nil {
			return err
		}
		addr := zoridEnv("ADDR")
		if addr == "" {
			addr = "127.0.0.1:8080"
		}
		sessions, err := sessionVerifierFromEnv()
		if err != nil {
			return err
		}
		srv := http.Server{Addr: addr, Handler: newAPIWithSessions(db, sessions, files), ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 15 * time.Second, WriteTimeout: 30 * time.Second, IdleTimeout: time.Minute}
		done := make(chan struct{})
		go func() {
			<-ctx.Done()
			shutdown, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			_ = srv.Shutdown(shutdown)
			close(done)
		}()
		if zoridEnv("SEARCH_WORKER") != "off" {
			workerCtx, cancelWorker := context.WithCancel(ctx)
			workerDone := make(chan struct{})
			go func() {
				defer close(workerDone)
				configuredSearchIndexer(db, files).run(workerCtx)
			}()
			defer func() {
				cancelWorker()
				<-workerDone
			}()
		}
		log.Printf("Zorid Object API listening on %s", addr)
		err = srv.ListenAndServe()
		if errors.Is(err, http.ErrServerClosed) {
			<-done
			return nil
		}
		return err
	default:
		return fmt.Errorf("unknown command %q", args[0])
	}
}

func configuredSearchIndexer(db *sql.DB, files fileStorage) searchIndexer {
	return searchIndexer{db: db, files: files, extract: zoridEnv("SEARCH_PDFTOTEXT"), embed: embedText}
}
