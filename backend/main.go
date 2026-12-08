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

func main() {
	if err := run(os.Args[1:]); err != nil {
		log.Fatal(err)
	}
}

func run(args []string) error {
	if len(args) == 0 {
		return fmt.Errorf("usage: klacd {migrate|provision|serve}")
	}
	dsn := os.Getenv("KLAC_DATABASE_URL")
	if dsn == "" {
		return fmt.Errorf("KLAC_DATABASE_URL is required")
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
	case "serve":
		if err := db.PingContext(ctx); err != nil {
			return err
		}
		files, err := fileStorageFromEnv()
		if err != nil {
			return err
		}
		addr := os.Getenv("KLAC_ADDR")
		if addr == "" {
			addr = "127.0.0.1:8080"
		}
		srv := http.Server{Addr: addr, Handler: newAPI(db, files), ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 15 * time.Second, WriteTimeout: 30 * time.Second, IdleTimeout: time.Minute}
		done := make(chan struct{})
		go func() {
			<-ctx.Done()
			shutdown, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			_ = srv.Shutdown(shutdown)
			close(done)
		}()
		log.Printf("Klac Object API listening on %s", addr)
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
