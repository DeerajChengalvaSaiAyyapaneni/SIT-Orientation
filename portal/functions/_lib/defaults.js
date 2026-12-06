// Default portal settings. Everything here can be changed in Staff > Settings (stored in D1).
export const DEFAULT_SETTINGS = {
  "orgName": "Stanford Institute of Technology",
  "logoUrl": "/assets/img/emblem.png",
  "welcome": "Please complete each step below. It takes about 60 to 75 minutes. Ask a staff member if you need help at any time.",
  "courses": [
    {
      "code": "BSB50420",
      "name": "Diploma of Leadership and Management",
      "llnd": "BSB50420"
    },
    {
      "code": "BSB60420",
      "name": "Advanced Diploma of Leadership and Management",
      "llnd": "BSB60420"
    },
    {
      "code": "BSB80120",
      "name": "Graduate Diploma of Management (Learning)",
      "llnd": "BSB80120"
    },
    {
      "code": "CPC30220",
      "name": "Certificate III in Carpentry",
      "llnd": "CPC30220"
    },
    {
      "code": "CPC30620",
      "name": "Certificate III in Painting and Decorating",
      "llnd": "CPC30620"
    },
    {
      "code": "CPC31320",
      "name": "Certificate III in Wall and Floor Tiling",
      "llnd": "CPC31320"
    },
    {
      "code": "CPC50220",
      "name": "Diploma of Building and Construction (Building)",
      "llnd": "CPC50220"
    },
    {
      "code": "SIT30821",
      "name": "Certificate III in Commercial Cookery",
      "llnd": "SIT30821"
    },
    {
      "code": "SIT40521",
      "name": "Certificate IV in Kitchen Management",
      "llnd": "SIT40521"
    },
    {
      "code": "SIT50422",
      "name": "Diploma of Hospitality Management",
      "llnd": "SIT50422"
    },
    {
      "code": "ICT60220",
      "name": "Advanced Diploma of Information Technology",
      "llnd": null
    }
  ],
  "steps": [
    "ptr",
    "llnd",
    "declaration",
    "videos"
  ],
  "ptr": {
    "mode": "form",
    "title": "Pre-Training Review (PTR)",
    "instructions": "This review helps us confirm the course suits you and plan any support you may need. (Placeholder form: replace it in Staff > Settings > PTR with your PTR link or fields.)",
    "url": "",
    "fields": [
      {
        "id": "highest_school",
        "label": "Highest school level completed",
        "type": "select",
        "options": [
          "Year 12 or equivalent",
          "Year 11",
          "Year 10",
          "Year 9 or below",
          "Never attended school"
        ],
        "required": true
      },
      {
        "id": "qualifications",
        "label": "Other qualifications completed (course name, institution, year)",
        "type": "textarea"
      },
      {
        "id": "english",
        "label": "How would you rate your English (reading, writing, speaking)?",
        "type": "radio",
        "options": [
          "Excellent",
          "Good",
          "Fair",
          "Need support"
        ],
        "required": true
      },
      {
        "id": "employment",
        "label": "Current employment status",
        "type": "select",
        "options": [
          "Full-time employed",
          "Part-time / casual employed",
          "Self-employed",
          "Unemployed - seeking work",
          "Not seeking work"
        ],
        "required": true
      },
      {
        "id": "experience",
        "label": "Describe any work experience related to this course",
        "type": "textarea"
      },
      {
        "id": "reasons",
        "label": "Why do you want to study this course?",
        "type": "textarea",
        "required": true
      },
      {
        "id": "goals",
        "label": "What are your career goals after completing the course?",
        "type": "textarea",
        "required": true
      },
      {
        "id": "rpl",
        "label": "Do you want to apply for Recognition of Prior Learning (RPL) or Credit Transfer?",
        "type": "radio",
        "options": [
          "Yes",
          "No",
          "Not sure"
        ],
        "required": true
      },
      {
        "id": "computer",
        "label": "Do you have access to a computer and the internet for study?",
        "type": "radio",
        "options": [
          "Yes",
          "No"
        ],
        "required": true
      },
      {
        "id": "support",
        "label": "Do you have any learning, health or other support needs we should know about?",
        "type": "textarea"
      },
      {
        "id": "confirm",
        "label": "I confirm the information above is true and correct",
        "type": "checkbox",
        "required": true
      }
    ]
  },
  "videos": [
    {
      "title": "Orientation video 1",
      "url": "",
      "description": "Video link to be added in Staff > Settings."
    },
    {
      "title": "Orientation video 2",
      "url": "",
      "description": "Video link to be added in Staff > Settings."
    }
  ],
  "listeningAudio": {
    "default": ""
  },
  "handover": {
    "chatLink": "",
    "users": "",
    "topic": "LMS handover",
    "template": "Hi team, {name} (Student ID: {studentNumber}) has completed orientation and the PTR for {course}. Please proceed with the LMS handover.",
    "showOnStudentScreen": false
  },
  "notifyEmails": "",
  "notify": {
    "llnd": true,
    "ptr": true,
    "declaration": true
  },
  "keyDateCategories": [
    "Orientation",
    "Course start",
    "Census date",
    "Payment due",
    "Assessment due",
    "Work placement",
    "Visa / COE",
    "Course end",
    "Other"
  ]
};
