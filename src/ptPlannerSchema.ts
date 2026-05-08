export const workoutPlanSchema = {
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "https://pt.fnt-works.com/pt-guide/workout-plan-schema.json",
  "title": "WorkoutPlan",
  "type": "object",
  "additionalProperties": false,
  "required": [
    "date",
    "title",
    "blocks"
  ],
  "properties": {
    "date": {
      "type": "string",
      "pattern": "^\\d{4}-\\d{2}-\\d{2}$",
      "description": "KST date in YYYY-MM-DD."
    },
    "title": {
      "type": "string",
      "minLength": 1,
      "maxLength": 120
    },
    "focus": {
      "type": "array",
      "items": {
        "type": "string",
        "minLength": 1,
        "maxLength": 40
      },
      "maxItems": 8
    },
    "notes": {
      "type": "string",
      "maxLength": 500
    },
    "blocks": {
      "type": "array",
      "minItems": 1,
      "maxItems": 8,
      "items": {
        "$ref": "#/$defs/block"
      }
    }
  },
  "$defs": {
    "block": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "type",
        "name",
        "items"
      ],
      "properties": {
        "type": {
          "type": "string",
          "enum": [
            "warmup",
            "main",
            "accessory",
            "finisher",
            "cooldown"
          ]
        },
        "name": {
          "type": "string",
          "minLength": 1,
          "maxLength": 80
        },
        "items": {
          "type": "array",
          "minItems": 1,
          "maxItems": 30,
          "items": {
            "$ref": "#/$defs/item"
          }
        }
      }
    },
    "item": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "order",
        "exercise",
        "loadType",
        "transitionRestSec"
      ],
      "properties": {
        "id": {
          "type": "string",
          "pattern": "^[a-z0-9]+(?:-[a-z0-9]+)*$",
          "minLength": 2,
          "maxLength": 60
        },
        "order": {
          "type": "integer",
          "minimum": 1,
          "maximum": 999
        },
        "exercise": {
          "type": "string",
          "minLength": 1,
          "maxLength": 120
        },
        "loadType": {
          "type": "string",
          "enum": [
            "weighted",
            "bodyweight",
            "timed",
            "distance"
          ]
        },
        "restSec": {
          "type": "integer",
          "minimum": 0,
          "maximum": 1800
        },
        "transitionRestSec": {
          "type": "integer",
          "minimum": 0,
          "maximum": 1800
        },
        "targetIncline": {
          "type": "number",
          "minimum": 0,
          "maximum": 30
        },
        "durationMin": {
          "type": "integer",
          "minimum": 1,
          "maximum": 300
        },
        "distanceKm": {
          "type": "number",
          "exclusiveMinimum": 0,
          "maximum": 100
        },
        "notes": {
          "type": "string",
          "maxLength": 300
        },
        "sets": {
          "type": "array",
          "minItems": 1,
          "maxItems": 20,
          "items": {
            "$ref": "#/$defs/set"
          }
        }
      },
      "allOf": [
        {
          "if": {
            "properties": {
              "loadType": {
                "const": "weighted"
              }
            }
          },
          "then": {
            "required": [
              "sets"
            ],
            "properties": {
              "sets": {
                "items": {
                  "allOf": [
                    {
                      "$ref": "#/$defs/set"
                    },
                    {
                      "required": [
                        "targetWeightKg"
                      ]
                    }
                  ]
                }
              }
            }
          }
        },
        {
          "if": {
            "properties": {
              "loadType": {
                "const": "bodyweight"
              }
            }
          },
          "then": {
            "required": [
              "sets"
            ]
          }
        },
        {
          "if": {
            "properties": {
              "loadType": {
                "const": "timed"
              }
            }
          },
          "then": {
            "anyOf": [
              {
                "required": [
                  "sets"
                ]
              },
              {
                "required": [
                  "durationMin"
                ]
              }
            ]
          }
        },
        {
          "if": {
            "properties": {
              "loadType": {
                "const": "distance"
              }
            }
          },
          "then": {
            "required": [
              "distanceKm"
            ]
          }
        }
      ]
    },
    "set": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "targetReps": {
          "type": "integer",
          "minimum": 1,
          "maximum": 100
        },
        "targetWeightKg": {
          "type": "number",
          "minimum": 0,
          "maximum": 1000
        },
        "targetSeconds": {
          "type": "integer",
          "minimum": 1,
          "maximum": 3600
        },
        "rpe": {
          "type": "number",
          "minimum": 1,
          "maximum": 10
        },
        "notes": {
          "type": "string",
          "maxLength": 200
        }
      },
      "anyOf": [
        {
          "required": [
            "targetReps"
          ]
        },
        {
          "required": [
            "targetSeconds"
          ]
        }
      ]
    }
  }
} as const
