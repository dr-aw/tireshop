package main

import (
	"log"
	"tireshop/internal/runtimeapp"
)

func main() {
	if err := runtimeapp.Run("exchange"); err != nil {
		log.Fatal(err)
	}
}
