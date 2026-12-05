export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const groqKey = process.env.GROQ_API_KEY ? process.env.GROQ_API_KEY.trim() : null;
  const geminiKey = process.env.GEMINI_API_KEY ? process.env.GEMINI_API_KEY.trim() : null;

  if (!groqKey && !geminiKey) {
    return res.status(200).json({ 
      reply: "Configuration Error: No valid API key found. Please set GROQ_API_KEY or GEMINI_API_KEY in Vercel Environment Variables." 
    });
  }

  try {
    const { message, history, action } = req.body;

    // STEP 1: Strict System Prompts
    let systemPrompt = "";
    if (action === "generate_scenario") {
      systemPrompt = "You are a customer service scenario generator for a bank. Generate a random frustrated customer issue and opening line in 2 short sentences. Do NOT output JSON.";
    } else if (action === "grade" || (message && message.includes("PETR scorecard"))) {
      systemPrompt = "You are a BPO Quality Assurance Auditor. Evaluate the associate on Plan, Engage, Transition, Recommend. Return ONLY a single raw JSON object: {\"Plan\": \"8/10\", \"Engage\": \"7/10\", \"Transition\": \"9/10\", \"Recommend\": \"8/10\", \"Feedback\": \"Good greeting and empathy.\"}";
    } else {
      systemPrompt = "CRITICAL ROLEPLAY RULE: You are strictly the BANK CUSTOMER on the phone. The user is the bank associate. Keep replies short (1-2 sentences). NEVER give associate/support instructions or pretend to be the bank.";
    }

    // -------------------------------------------------------------
    // OPTION A: GROQ PROVIDER (IF GROQ_API_KEY IS AVAILABLE)
    // -------------------------------------------------------------
    if (groqKey) {
      const modelsRes = await fetch("https://api.groq.com/openai/v1/models", {
        headers: { "Authorization": `Bearer ${groqKey}` }
      });
      const modelsData = await modelsRes.json();

      if (modelsRes.ok && modelsData.data && modelsData.data.length > 0) {
        // Exclude security prompt guards, audio models, and third-party models
        const validChatModels = modelsData.data
          .map(m => m.id)
          .filter(id => {
            const lower = id.toLowerCase();
            return !lower.includes("guard") && 
                   !lower.includes("whisper") && 
                   !lower.includes("vision") && 
                   !lower.includes("embed") && 
                   !lower.includes("orpheus") && 
                   !lower.includes("canopylabs") &&
                   !lower.includes("safetensors");
          });

        const preferred = ["llama-3.3-70b-versatile", "llama-3.1-8b-instant", "gemma2-9b-it"];
        const selectedModel = preferred.find(p => validChatModels.includes(p)) || validChatModels[0];

        if (selectedModel) {
          const cleanHistory = Array.isArray(history)
            ? history
                .filter(item => item && (item.role === 'user' || item.role === 'assistant') && typeof item.content === 'string')
                .map(item => ({ role: item.role, content: item.content }))
            : [];

          const chatRes = await fetch("https://api.groq.com/openai/v1/chat/completions", {
            method: "POST",
            headers: {
              "Authorization": `Bearer ${groqKey}`,
              "Content-Type": "application/json"
            },
            body: JSON.stringify({
              model: selectedModel,
              messages: [
                { role: "system", content: systemPrompt },
                ...cleanHistory,
                { role: "user", content: message || "Hello" }
              ],
              temperature: action === "grade" ? 0.1 : 0.7
            })
          });

          const chatData = await chatRes.json();
          if (chatRes.ok && chatData.choices?.[0]?.message?.content) {
            return res.status(200).json({ reply: chatRes.choices[0].message.content });
          }
        }
      }
    }

    // -------------------------------------------------------------
    // OPTION B: GEMINI PROVIDER (DYNAMIC MODEL DISCOVERY)
    // -------------------------------------------------------------
    if (geminiKey) {
      const modelsRes = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${geminiKey}`);
      const modelsData = await modelsRes.json();

      if (!modelsRes.ok || !modelsData.models) {
        return res.status(200).json({ 
          reply: `Gemini Key Error: ${modelsData.error?.message || "Invalid GEMINI_API_KEY."}` 
        });
      }

      // Find models that support generateContent
      const validGeminiModels = modelsData.models
        .filter(m => m.supportedGenerationMethods && m.supportedGenerationMethods.includes("generateContent"))
        .map(m => m.name); // Returns format: "models/gemini-..."

      const selectedGeminiModel = validGeminiModels.find(m => m.includes("flash")) || 
                                  validGeminiModels.find(m => m.includes("pro")) || 
                                  validGeminiModels[0];

      if (!selectedGeminiModel) {
        return res.status(200).json({ reply: "Error: No valid content generation models found for this Gemini key." });
      }

      const formattedHistory = [];
      if (Array.isArray(history)) {
        history.forEach(h => {
          if (!h || !h.content) return;
          const role = h.role === 'assistant' ? 'model' : 'user';
          if (formattedHistory.length === 0 && role === 'model') return;
          if (formattedHistory.length > 0 && formattedHistory[formattedHistory.length - 1].role === role) return;
          formattedHistory.push({ role, parts: [{ text: h.content }] });
        });
      }

      if (formattedHistory.length === 0 || formattedHistory[formattedHistory.length - 1].role !== 'user') {
        formattedHistory.push({ role: "user", parts: [{ text: message || "Hello" }] });
      }

      const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/${selectedGeminiModel}:generateContent?key=${geminiKey}`;
      
      const geminiRes = await fetch(geminiUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          system_instruction: { parts: [{ text: systemPrompt }] },
          contents: formattedHistory,
          generationConfig: { temperature: action === "grade" ? 0.1 : 0.7 }
        })
      });

      const geminiData = await geminiRes.json();
      const replyText = geminiData.candidates?.[0]?.content?.parts?.[0]?.text;

      if (geminiRes.ok && replyText) {
        return res.status(200).json({ reply: replyText });
      }

      return res.status(200).json({ reply: `Gemini Error (${selectedGeminiModel}): ${geminiData.error?.message || JSON.stringify(geminiData)}` });
    }

  } catch (err) {
    return res.status(200).json({ reply: "Server Exception: " + err.message });
  }
}
